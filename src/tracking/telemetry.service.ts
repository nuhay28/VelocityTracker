import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'crypto';
import type { Bus, BusDirection } from '../buses/bus.interface.js';
import { BusesService } from '../buses/buses.service.js';
import { Role } from '../common/enums/role.enum.js';
import type { JwtPayload } from '../common/interfaces/authenticated-request.interface.js';
import { haversineMeters, PathPoint } from '../common/utils/geo.util.js';
import { MlEtaService } from '../ml/ml-eta.service.js';
import { RoutesService } from '../routes/routes.service.js';
import type { BusPosition } from './bus-position.interface.js';
import type { BlePairDto } from './dto/ble-pair.dto.js';
import type { CrewHeartbeatDto } from './dto/crew-heartbeat.dto.js';
import type { CrewTakeoverDto } from './dto/crew-takeover.dto.js';
import type { HardwarePingDto } from './dto/hardware-ping.dto.js';
import type { TelemetryPingDto } from './dto/telemetry-ping.dto.js';
import { headingAt } from './path.util.js';
import { classifyNextStop, snapToPath } from './snap.util.js';
import type {
  ConnectionHealth,
  FailoverReason,
  FleetAlertCode,
  FleetBusHealth,
  FleetConnectionAlert,
  FleetHealthSnapshot,
  LockMode,
  RouteDeviation,
  SignalQuality,
  TelemetrySource,
} from './telemetry.interface.js';
import { TrackingBroadcaster } from './tracking.broadcaster.js';
import { TrackingService } from './tracking.service.js';

export const VELOCITY_BLE_SERVICE_UUID = '56540001-5645-4c4f-8000-00805f9b34fb';
export const VELOCITY_BLE_INFO_UUID = '56540002-5645-4c4f-8000-00805f9b34fb';
export const VELOCITY_BLE_NONCE_UUID = '56540003-5645-4c4f-8000-00805f9b34fb';
export const VELOCITY_BLE_SIG_UUID = '56540004-5645-4c4f-8000-00805f9b34fb';
const MAX_CREW_ACCURACY_METERS = 100;

interface CrewSlotState {
  userId: string | null;
  armed: boolean;
  lastHeartbeatAt: number;
  lastPingAt: number;
  batteryPct: number | null;
  signalQuality: SignalQuality | null;
  bleConnected: boolean;
  bleRssi: number | null;
  bleTrust: 'cryptographic' | 'passive_rssi' | null;
  bleExpiresAt: number;
  healthyStreak: number;
  firstHealthyAt: number;
  needsConvergence: boolean;
  lastRawPoint: PathPoint | null;
  lastRawAt: number;
}

interface MotionState {
  lastSegIdx?: number;
  progressM: number;
  smoothedSpeedMps: number;
  lastMovingAt: number;
  lastPingAt: number;
  lastRealPoint: PathPoint | null;
  lastRealAt: number;
  offRouteStreak: number;
  wrongDirStreak: number;
  turnaroundStreak: number;
  dwellStartAt: number | null;
  currentDeviation: RouteDeviation;
  offRouteMeters: number;
  lastNotifiedStopKey: string | null;
}

export interface TelemetrySession {
  busId: string;
  plateNumber: string;
  routeId: string;
  routeCode: string;
  direction: BusDirection;
  activeSource: TelemetrySource;
  connectionHealth: ConnectionHealth;
  lockMode: LockMode;
  manualLockUntil: number;
  bleBridgedBy: 'driver' | 'ticketer' | null;
  driverSlot: CrewSlotState;
  ticketerSlot: CrewSlotState;
  hardwareSlot: {
    deviceId: string | null;
    lastPingAt: number;
  };
  motion: MotionState;
  recentFailovers: Array<{
    at: string;
    from: TelemetrySource;
    to: TelemetrySource;
    reason: FailoverReason;
  }>;
  staleAlerted: boolean;
  offlineAlerted: boolean;
  lowBatteryAlerted: boolean;
}

interface BleChallengeRecord {
  challengeId: string;
  busId: string;
  userId: string;
  nonce: string;
  expiresAtMs: number;
}

export interface TelemetryIngestResult {
  accepted: boolean;
  reason?: string;
  mode?: 'live' | 'backfill';
  activeSource: TelemetrySource;
  connectionHealth: ConnectionHealth;
  position: BusPosition | null;
}

function createEmptyCrewSlot(userId: string | null): CrewSlotState {
  return {
    userId,
    armed: false,
    lastHeartbeatAt: 0,
    lastPingAt: 0,
    batteryPct: null,
    signalQuality: null,
    bleConnected: false,
    bleRssi: null,
    bleTrust: null,
    bleExpiresAt: 0,
    healthyStreak: 0,
    firstHealthyAt: 0,
    needsConvergence: false,
    lastRawPoint: null,
    lastRawAt: 0,
  };
}

function safeHexEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a.toLowerCase());
  const bufB = Buffer.from(b.toLowerCase());
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

@Injectable()
export class TelemetryService {
  private readonly logger = new Logger(TelemetryService.name);
  private readonly sessions = new Map<string, TelemetrySession>();
  private readonly bleChallenges = new Map<string, BleChallengeRecord>();
  private readonly alerts: FleetConnectionAlert[] = [];

  constructor(
    private readonly config: ConfigService,
    private readonly routes: RoutesService,
    private readonly buses: BusesService,
    private readonly tracking: TrackingService,
    private readonly broadcaster: TrackingBroadcaster,
    @Optional() private readonly mlEta?: MlEtaService,
  ) {}

  get silenceMs(): number {
    return Number(this.config.get<string>('TELEMETRY_SILENCE_MS')) || 15_000;
  }

  get offlineMs(): number {
    return Number(this.config.get<string>('TELEMETRY_OFFLINE_MS')) || 60_000;
  }

  get bleLeaseTtlMs(): number {
    return Number(this.config.get<string>('BLE_LEASE_TTL_MS')) || 12_000;
  }

  get stopDwellSeconds(): number {
    return Number(this.config.get<string>('STOP_DWELL_SECONDS')) || 20;
  }

  get failbackMinSpanMs(): number {
    const raw = this.config.get<string>('FAILBACK_MIN_SPAN_MS');
    return raw !== undefined && raw !== '' ? Number(raw) : 8_000;
  }

  isSimulatedControlActive(busId: string): boolean {
    const session = this.sessions.get(busId);
    if (!session) return true;
    return session.activeSource === 'SIMULATOR';
  }

  getOrCreateSession(busId: string, now = Date.now()): TelemetrySession {
    const bus = this.buses.findOne(busId);
    let session = this.sessions.get(bus.id);
    if (!session) {
      session = {
        busId: bus.id,
        plateNumber: bus.plateNumber,
        routeId: bus.routeId,
        routeCode: bus.routeCode,
        direction: bus.direction,
        activeSource: 'SIMULATOR',
        connectionHealth: 'SIMULATED',
        lockMode: 'AUTO',
        manualLockUntil: 0,
        bleBridgedBy: null,
        driverSlot: createEmptyCrewSlot(bus.driverId),
        ticketerSlot: createEmptyCrewSlot(bus.ticketerId),
        hardwareSlot: {
          deviceId: bus.hardwareDeviceId,
          lastPingAt: 0,
        },
        motion: {
          progressM: 0,
          smoothedSpeedMps: 4.8,
          lastMovingAt: now,
          lastPingAt: now,
          lastRealPoint: null,
          lastRealAt: 0,
          offRouteStreak: 0,
          wrongDirStreak: 0,
          turnaroundStreak: 0,
          dwellStartAt: null,
          currentDeviation: 'ON_ROUTE',
          offRouteMeters: 0,
          lastNotifiedStopKey: null,
        },
        recentFailovers: [],
        staleAlerted: false,
        offlineAlerted: false,
        lowBatteryAlerted: false,
      };
      this.sessions.set(bus.id, session);
    } else {
      session.driverSlot.userId = bus.driverId;
      session.ticketerSlot.userId = bus.ticketerId;
      session.hardwareSlot.deviceId = bus.hardwareDeviceId;
      session.direction = bus.direction;
    }
    return session;
  }

  buildSimulatorPosition(
    busId: string,
    progressM: number,
    lat: number,
    lng: number,
    speedMps: number,
    now = Date.now(),
  ): BusPosition {
    const bus = this.buses.findOne(busId);
    const route = this.routes.findOne(bus.routeId);
    const path = this.tracking.getDirectionalPath(route, bus.direction);
    const session = this.getOrCreateSession(bus.id, now);

    session.activeSource = 'SIMULATOR';
    session.connectionHealth = 'SIMULATED';
    session.motion.progressM = progressM;
    session.motion.smoothedSpeedMps = Number(speedMps.toFixed(2));
    session.motion.lastPingAt = now;
    session.motion.offRouteMeters = 0;
    session.motion.currentDeviation = 'ON_ROUTE';

    const { geofenceStatus, nextStop } = classifyNextStop(
      path,
      progressM,
      { lat, lng },
      Math.max(3.0, Math.min(16.7, speedMps)),
    );

    const position: BusPosition = {
      busId: bus.id,
      plateNumber: bus.plateNumber,
      routeCode: route.code,
      direction: bus.direction,
      lat,
      lng,
      speedMps: Number(speedMps.toFixed(2)),
      progressM: Number(progressM.toFixed(1)),
      updatedAt: new Date(now).toISOString(),
      source: 'SIMULATOR',
      isSimulated: true,
      connectionHealth: 'SIMULATED',
      headingDeg: headingAt(path, progressM),
      smoothedSpeedMps: Number(speedMps.toFixed(2)),
      offRouteMeters: 0,
      deviationStatus: 'ON_ROUTE',
      geofenceStatus,
      nextStop,
      lastPingAgeMs: 0,
    };

    return this.tracking.update(position);
  }

  createBleChallenge(busId: string, user: JwtPayload, now = Date.now()) {
    const bus = this.buses.findOne(busId);
    this.assertCrewAccess(bus, user);

    const challengeId = randomUUID();
    const nonce = randomBytes(16).toString('hex');
    const expiresAtMs = now + 120_000;
    this.bleChallenges.set(challengeId, {
      challengeId,
      busId: bus.id,
      userId: user.sub,
      nonce,
      expiresAtMs,
    });

    return {
      challengeId,
      nonce,
      expectedBeaconId: bus.bleBeaconId,
      serviceUuid: VELOCITY_BLE_SERVICE_UUID,
      characteristics: {
        info: VELOCITY_BLE_INFO_UUID,
        nonce: VELOCITY_BLE_NONCE_UUID,
        signature: VELOCITY_BLE_SIG_UUID,
      },
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  pairBle(dto: BlePairDto, user: JwtPayload, now = Date.now()) {
    const bus = this.buses.findOne(dto.busId);
    const slotRole = this.assertCrewAccess(bus, user);

    const challenge = this.bleChallenges.get(dto.challengeId);
    if (!challenge || challenge.busId !== bus.id || challenge.userId !== user.sub) {
      throw new BadRequestException('Invalid BLE pairing challenge');
    }
    if (now > challenge.expiresAtMs) {
      this.bleChallenges.delete(dto.challengeId);
      throw new BadRequestException('BLE pairing challenge expired');
    }
    if (bus.bleBeaconId && dto.beaconId !== bus.bleBeaconId) {
      throw new BadRequestException('BLE beacon ID does not match vehicle');
    }
    if (dto.rssi < -85) {
      throw new BadRequestException('BLE signal too weak (RSSI must be >= -85 dBm)');
    }

    let bleTrust: 'cryptographic' | 'passive_rssi' = 'passive_rssi';
    if (dto.signature) {
      const secret = this.config.get<string>('DEVICE_INGEST_SECRET')?.trim();
      if (!secret) {
        throw new ForbiddenException('BLE cryptographic verification secret is not configured');
      }
      const expected = createHmac('sha256', secret).update(challenge.nonce).digest('hex');
      if (!safeHexEquals(dto.signature, expected)) {
        throw new ForbiddenException('Invalid BLE cryptographic signature');
      }
      bleTrust = 'cryptographic';
    }

    this.bleChallenges.delete(dto.challengeId);
    const session = this.getOrCreateSession(bus.id, now);
    const slot = slotRole === 'driver' ? session.driverSlot : session.ticketerSlot;
    slot.bleConnected = true;
    slot.bleRssi = dto.rssi;
    slot.bleTrust = bleTrust;
    slot.bleExpiresAt = now + 15_000;

    if (
      session.activeSource !== 'HARDWARE_GPS' &&
      (slotRole === 'driver' || session.activeSource === 'TICKETER_FAILOVER' || session.activeSource === 'SIMULATOR')
    ) {
      session.bleBridgedBy = slotRole;
      this.transitionSource(session, 'BLE_VEHICLE_LINK', 'BLE_LINK_ESTABLISHED', now);
    }

    return {
      paired: true,
      bleTrust,
      busId: bus.id,
      beaconId: dto.beaconId,
      activeSource: session.activeSource,
    };
  }

  ingestHardwarePing(dto: HardwarePingDto, now = Date.now()): TelemetryIngestResult {
    const bus = this.buses.findByHardwareDeviceId(dto.hardwareDeviceId);
    if (!bus) {
      throw new NotFoundException(`Unknown hardwareDeviceId '${dto.hardwareDeviceId}'`);
    }

    const session = this.getOrCreateSession(bus.id, now);
    session.hardwareSlot.deviceId = dto.hardwareDeviceId;
    session.hardwareSlot.lastPingAt = now;
    session.staleAlerted = false;
    session.offlineAlerted = false;

    if (session.activeSource !== 'HARDWARE_GPS') {
      session.bleBridgedBy = null;
      this.transitionSource(session, 'HARDWARE_GPS', 'HARDWARE_ONLINE', now);
    }

    const position = this.applyMotionUpdate(bus, session, {
      lat: dto.lat,
      lng: dto.lng,
      speedMps: dto.speedMps,
      headingDeg: dto.headingDeg,
      signalQuality: 'good',
      now,
      clampBackward: false,
    });

    return {
      accepted: true,
      mode: 'live',
      activeSource: session.activeSource,
      connectionHealth: session.connectionHealth,
      position,
    };
  }

  ingestCrewPing(
    user: JwtPayload,
    dto: TelemetryPingDto,
    now = Date.now(),
  ): TelemetryIngestResult {
    const bus = this.buses.findOne(dto.busId);
    const slotRole = this.assertCrewAccess(bus, user);
    const session = this.getOrCreateSession(bus.id, now);

    if (dto.backfill) {
      if (dto.accuracyMeters !== undefined && dto.accuracyMeters > MAX_CREW_ACCURACY_METERS) {
        return {
          accepted: false,
          reason: 'LOW_ACCURACY',
          mode: 'backfill',
          activeSource: session.activeSource,
          connectionHealth: session.connectionHealth,
          position: this.tracking.get(bus.id) ?? null,
        };
      }
      const route = this.routes.findOne(bus.routeId);
      const path = this.tracking.getDirectionalPath(route, bus.direction);
      const currPt: PathPoint = { lat: dto.lat, lng: dto.lng };
      const snap = snapToPath(path, currPt, { headingDeg: dto.headingDeg ?? null });
      const slot = slotRole === 'driver' ? session.driverSlot : session.ticketerSlot;
      if (now >= slot.lastRawAt) {
        slot.lastRawPoint = currPt;
        slot.lastRawAt = now;
      }

      const mappedCrowd = dto.crowdLevel === 'full' ? 'high' : dto.crowdLevel;
      this.mlEta?.recordTelemetryUpdate({
        busId: bus.id,
        routeCode: route.code,
        operator: route.operator,
        direction: bus.direction,
        lat: snap.snappedPoint.lat,
        lng: snap.snappedPoint.lng,
        speedMps: dto.speedMps ?? Math.max(2.0, session.motion.smoothedSpeedMps),
        progressM: snap.progressM,
        timestampMs: now,
        crowdLevel: mappedCrowd,
        pathStops: path.stops,
      });

      return {
        accepted: true,
        mode: 'backfill',
        activeSource: session.activeSource,
        connectionHealth: session.connectionHealth,
        position: this.tracking.get(bus.id) ?? null,
      };
    }

    const slot = slotRole === 'driver' ? session.driverSlot : session.ticketerSlot;
    if (dto.batteryPct !== undefined) {
      slot.batteryPct = dto.batteryPct;
      if (dto.batteryPct <= 15 && !session.lowBatteryAlerted) {
        session.lowBatteryAlerted = true;
        this.emitAlert(
          session,
          'warning',
          'LOW_CREW_BATTERY',
          `${slotRole === 'driver' ? 'Driver' : 'Ticketer'} battery at ${dto.batteryPct}% on ${bus.plateNumber}`,
          now,
        );
      } else if (dto.batteryPct > 20) {
        session.lowBatteryAlerted = false;
      }
    }
    if (dto.signalQuality !== undefined) {
      slot.signalQuality = dto.signalQuality;
    }

    // Check BLE continuity on ping
    if (dto.bleConnected === false) {
      slot.bleConnected = false;
      slot.bleRssi = null;
      slot.bleTrust = null;
      if (session.activeSource === 'BLE_VEHICLE_LINK' && session.bleBridgedBy === slotRole) {
        session.bleBridgedBy = null;
        const degraded = slotRole === 'driver' ? 'DRIVER_PHONE' : 'TICKETER_FAILOVER';
        this.transitionSource(session, degraded, 'BLE_LINK_LOST', now);
      }
    } else if (dto.bleConnected === true && slot.bleConnected) {
      slot.bleExpiresAt = now + this.bleLeaseTtlMs;
      if (dto.bleRssi !== undefined) slot.bleRssi = dto.bleRssi;
    } else if (slot.bleConnected && now > slot.bleExpiresAt) {
      slot.bleConnected = false;
      slot.bleTrust = null;
      if (session.activeSource === 'BLE_VEHICLE_LINK' && session.bleBridgedBy === slotRole) {
        session.bleBridgedBy = null;
        const degraded = slotRole === 'driver' ? 'DRIVER_PHONE' : 'TICKETER_FAILOVER';
        this.transitionSource(session, degraded, 'BLE_LINK_LOST', now);
      }
    }

    // Immediate failover if active driver hits <=10% battery or offline signal
    if (
      slotRole === 'driver' &&
      (session.activeSource === 'DRIVER_PHONE' ||
        (session.activeSource === 'BLE_VEHICLE_LINK' && session.bleBridgedBy === 'driver'))
    ) {
      const lowBatt = dto.batteryPct !== undefined && dto.batteryPct <= 10;
      const offlineSig = dto.signalQuality === 'offline';
      if (lowBatt || offlineSig) {
        if (this.isTicketerStandbyFresh(session, now)) {
          this.promoteTicketer(
            session,
            offlineSig ? 'SIGNAL_OFFLINE' : 'LOW_BATTERY',
            'AUTO',
            now,
          );
          return {
            accepted: false,
            reason: offlineSig ? 'FAILOVER_SIGNAL_OFFLINE' : 'FAILOVER_LOW_BATTERY',
            activeSource: session.activeSource,
            connectionHealth: session.connectionHealth,
            position: this.tracking.get(bus.id) ?? null,
          };
        }
      }
    }

    // Sanity gating 1: Reject low-accuracy fixes (> 100m; tolerates indoor A-GPS while blocking coarse cell jumps)
    if (dto.accuracyMeters !== undefined && dto.accuracyMeters > MAX_CREW_ACCURACY_METERS) {
      return {
        accepted: false,
        reason: 'LOW_ACCURACY',
        activeSource: session.activeSource,
        connectionHealth: session.connectionHealth,
        position: this.tracking.get(bus.id) ?? null,
      };
    }

    // Sanity gating 2: Reject physical teleportation spikes (> 120 km/h = 33.3 m/s),
    // except when a recovering driver is converging onto the bus's active live position.
    const currPt: PathPoint = { lat: dto.lat, lng: dto.lng };
    const currentPos = this.tracking.get(bus.id);
    const convergingOntoBus =
      slotRole === 'driver' &&
      session.activeSource === 'TICKETER_FAILOVER' &&
      currentPos !== undefined &&
      haversineMeters(currentPos, currPt) <= 80;

    if (!convergingOntoBus && slot.lastRawPoint && slot.lastRawAt > 0) {
      const dtSec = (now - slot.lastRawAt) / 1000;
      if (dtSec > 0 && dtSec < 30) {
        const impliedSpeed = haversineMeters(slot.lastRawPoint, currPt) / dtSec;
        if (impliedSpeed > 33.3) {
          return {
            accepted: false,
            reason: 'TELEPORT_SPIKE',
            activeSource: session.activeSource,
            connectionHealth: session.connectionHealth,
            position: currentPos ?? null,
          };
        }
      }
    }

    // Fail-back anti-teleportation check BEFORE mutating driver slot raw point / streak
    let clampBackward = false;
    if (
      slotRole === 'driver' &&
      (session.activeSource === 'TICKETER_FAILOVER' ||
        (session.activeSource === 'BLE_VEHICLE_LINK' && session.bleBridgedBy === 'ticketer'))
    ) {
      const deltaM = currentPos ? haversineMeters(currentPos, currPt) : 0;
      const convergenceLimit = slot.needsConvergence ? 80 : 120;
      if (deltaM > convergenceLimit) {
        slot.needsConvergence = true;
        slot.healthyStreak = 0;
        slot.firstHealthyAt = 0;
        slot.lastPingAt = now;
        return {
          accepted: false,
          reason: 'FAILBACK_ANTI_TELEPORT_WAIT',
          activeSource: session.activeSource,
          connectionHealth: session.connectionHealth,
          position: currentPos ?? null,
        };
      }
    }

    slot.lastRawPoint = currPt;
    slot.lastRawAt = now;
    slot.lastPingAt = now;
    session.staleAlerted = false;
    session.offlineAlerted = false;

    if (slotRole === 'ticketer') {
      slot.armed = true;
      slot.lastHeartbeatAt = now;
    }

    if (slotRole === 'driver') {
      const isHealthy =
        dto.signalQuality !== 'offline' && (dto.batteryPct === undefined || dto.batteryPct > 15);
      if (isHealthy) {
        if (slot.healthyStreak === 0) slot.firstHealthyAt = now;
        slot.healthyStreak += 1;
      } else {
        slot.healthyStreak = 0;
        slot.firstHealthyAt = 0;
      }
    }

    // Authority check: HARDWARE_GPS priority 1
    if (
      session.activeSource === 'HARDWARE_GPS' &&
      now - session.hardwareSlot.lastPingAt <= this.silenceMs
    ) {
      return {
        accepted: false,
        reason: 'HIGHER_PRIORITY_ACTIVE',
        activeSource: session.activeSource,
        connectionHealth: session.connectionHealth,
        position: currentPos ?? null,
      };
    }

    // Arbitrate source transitions
    if (
      session.activeSource === 'SIMULATOR' ||
      session.activeSource === 'HARDWARE_GPS' ||
      session.connectionHealth === 'STALE' ||
      session.connectionHealth === 'OFFLINE'
    ) {
      const targetSource: TelemetrySource = slot.bleConnected
        ? 'BLE_VEHICLE_LINK'
        : slotRole === 'driver'
          ? 'DRIVER_PHONE'
          : 'TICKETER_FAILOVER';
      session.bleBridgedBy = slot.bleConnected ? slotRole : null;
      this.transitionSource(
        session,
        targetSource,
        slot.bleConnected ? 'BLE_LINK_ESTABLISHED' : 'DRIVER_RECOVERED',
        now,
      );
    } else if (
      session.activeSource === 'DRIVER_PHONE' ||
      (session.activeSource === 'BLE_VEHICLE_LINK' && session.bleBridgedBy === 'driver')
    ) {
      if (slotRole === 'ticketer') {
        const driverExpired =
          session.driverSlot.lastPingAt === 0 || now - session.driverSlot.lastPingAt > this.silenceMs;
        if (!driverExpired) {
          return {
            accepted: false,
            reason: 'STANDBY_DRIVER_ACTIVE',
            activeSource: session.activeSource,
            connectionHealth: session.connectionHealth,
            position: currentPos ?? null,
          };
        }
        this.promoteTicketer(session, 'PING_SILENCE_TIMEOUT', 'AUTO', now);
      } else if (slot.bleConnected && session.activeSource !== 'BLE_VEHICLE_LINK') {
        session.bleBridgedBy = 'driver';
        this.transitionSource(session, 'BLE_VEHICLE_LINK', 'BLE_LINK_ESTABLISHED', now);
      }
    } else if (
      session.activeSource === 'TICKETER_FAILOVER' ||
      (session.activeSource === 'BLE_VEHICLE_LINK' && session.bleBridgedBy === 'ticketer')
    ) {
      if (slotRole === 'ticketer') {
        if (slot.bleConnected && session.activeSource !== 'BLE_VEHICLE_LINK') {
          session.bleBridgedBy = 'ticketer';
          this.transitionSource(session, 'BLE_VEHICLE_LINK', 'BLE_LINK_ESTABLISHED', now);
        }
      } else if (slotRole === 'driver') {
        // Attempt fail-back without bus teleportation
        if (session.lockMode !== 'AUTO') {
          return {
            accepted: false,
            reason: 'MANUAL_LOCK_ACTIVE',
            activeSource: session.activeSource,
            connectionHealth: session.connectionHealth,
            position: currentPos ?? null,
          };
        }

        const spanOk = now - session.driverSlot.firstHealthyAt >= this.failbackMinSpanMs;
        if (session.driverSlot.healthyStreak < 3 || !spanOk) {
          return {
            accepted: false,
            reason: 'FAILBACK_WARMING_UP',
            activeSource: session.activeSource,
            connectionHealth: session.connectionHealth,
            position: currentPos ?? null,
          };
        }

        // Fail-back approved!
        session.driverSlot.needsConvergence = false;
        clampBackward = true;
        const recoveredSource: TelemetrySource = session.driverSlot.bleConnected
          ? 'BLE_VEHICLE_LINK'
          : 'DRIVER_PHONE';
        session.bleBridgedBy = session.driverSlot.bleConnected ? 'driver' : null;
        this.transitionSource(session, recoveredSource, 'DRIVER_RECOVERED', now);
        this.broadcaster.emitToUser(bus.driverId, 'crew:promote-telemetry', {
          busId: bus.id,
          reason: 'DRIVER_RECOVERED',
          targetCadenceMs: 2000,
        });
        this.broadcaster.emitToUser(bus.ticketerId, 'crew:standby-telemetry', {
          busId: bus.id,
          reason: 'DRIVER_RECOVERED',
          targetCadenceMs: 10000,
        });
        this.emitAlert(
          session,
          'info',
          'FAILBACK_TO_DRIVER',
          `Driver phone recovered cleanly on ${bus.plateNumber} (${bus.routeCode})`,
          now,
        );
      }
    }

    const position = this.applyMotionUpdate(bus, session, {
      lat: dto.lat,
      lng: dto.lng,
      speedMps: dto.speedMps,
      headingDeg: dto.headingDeg,
      signalQuality: dto.signalQuality ?? 'good',
      crowdLevel: dto.crowdLevel,
      now,
      clampBackward,
    });

    return {
      accepted: true,
      mode: 'live',
      activeSource: session.activeSource,
      connectionHealth: session.connectionHealth,
      position,
    };
  }

  ingestHeartbeat(user: JwtPayload, dto: CrewHeartbeatDto, now = Date.now()) {
    const bus = this.buses.findOne(dto.busId);
    const slotRole = this.assertCrewAccess(bus, user);
    const session = this.getOrCreateSession(bus.id, now);
    const slot = slotRole === 'driver' ? session.driverSlot : session.ticketerSlot;

    slot.armed = dto.armed;
    slot.lastHeartbeatAt = now;
    if (dto.batteryPct !== undefined) slot.batteryPct = dto.batteryPct;
    if (dto.signalQuality !== undefined) slot.signalQuality = dto.signalQuality;
    if (dto.bleConnected !== undefined) {
      if (dto.bleConnected) {
        slot.bleConnected = true;
        if (!slot.bleTrust) slot.bleTrust = 'passive_rssi';
        slot.bleExpiresAt = now + this.bleLeaseTtlMs;
      } else {
        slot.bleConnected = false;
        slot.bleRssi = null;
        slot.bleTrust = null;
      }
    }

    return {
      ok: true,
      busId: bus.id,
      role: slotRole,
      armed: slot.armed,
      activeSource: session.activeSource,
    };
  }

  handover(user: JwtPayload, dto: CrewTakeoverDto, now = Date.now()) {
    const bus = this.buses.findOne(dto.busId);
    const slotRole = this.assertCrewAccess(bus, user, 'driver');
    const session = this.getOrCreateSession(bus.id, now);

    if (slotRole === 'driver') {
      this.promoteTicketer(session, 'MANUAL_HANDOVER', 'MANUAL_TICKETER', now);
      session.manualLockUntil = now + 30_000;
    } else {
      // Ticketer hands back to driver
      session.lockMode = 'AUTO';
      session.manualLockUntil = 0;
      const target: TelemetrySource = session.driverSlot.bleConnected
        ? 'BLE_VEHICLE_LINK'
        : 'DRIVER_PHONE';
      session.bleBridgedBy = session.driverSlot.bleConnected ? 'driver' : null;
      this.transitionSource(session, target, 'MANUAL_HANDOVER', now);
      this.broadcaster.emitToUser(bus.driverId, 'crew:promote-telemetry', {
        busId: bus.id,
        reason: 'MANUAL_HANDOVER',
        targetCadenceMs: 2000,
      });
      this.broadcaster.emitToUser(bus.ticketerId, 'crew:standby-telemetry', {
        busId: bus.id,
        reason: 'MANUAL_HANDOVER',
        targetCadenceMs: 10000,
      });
    }

    return {
      ok: true,
      busId: bus.id,
      activeSource: session.activeSource,
      lockMode: session.lockMode,
    };
  }

  takeover(user: JwtPayload, dto: CrewTakeoverDto, now = Date.now()) {
    const bus = this.buses.findOne(dto.busId);
    const slotRole = this.assertCrewAccess(bus, user, 'ticketer');
    const session = this.getOrCreateSession(bus.id, now);
    const callerSlot = slotRole === 'driver' ? session.driverSlot : session.ticketerSlot;

    // Anti-Spoofing Guard when bus has a verified live non-simulated fix < 120s old
    if (session.motion.lastRealPoint && now - session.motion.lastRealAt < 120_000) {
      const elapsedSec = Math.max(0, (now - session.motion.lastRealAt) / 1000);
      const bleTrusted = Boolean(
        dto.bleConnected &&
          callerSlot.bleConnected &&
          callerSlot.bleTrust === 'cryptographic' &&
          now <= callerSlot.bleExpiresAt,
      );
      const hasCoords = dto.lat !== undefined && dto.lng !== undefined;
      const allowedRadius = 150 + 30 * elapsedSec;
      const distanceM = hasCoords
        ? haversineMeters({ lat: dto.lat as number, lng: dto.lng as number }, session.motion.lastRealPoint)
        : Number.POSITIVE_INFINITY;

      if (!bleTrusted && distanceM > allowedRadius) {
        this.emitAlert(
          session,
          'critical',
          'TAKEOVER_REJECTED_SPOOF',
          `Rejected suspicious takeover on ${bus.plateNumber}: caller distance ${Math.round(distanceM)}m exceeds ${Math.round(allowedRadius)}m`,
          now,
        );
        throw new ForbiddenException('TAKEOVER_LOCATION_MISMATCH');
      }
    }

    if (slotRole === 'ticketer') {
      session.ticketerSlot.armed = true;
      session.ticketerSlot.lastHeartbeatAt = now;
      this.promoteTicketer(session, 'TICKETER_TAKEOVER', 'MANUAL_TICKETER', now);
      session.manualLockUntil = now + 30_000;
    } else {
      session.lockMode = 'MANUAL_DRIVER';
      session.manualLockUntil = now + 30_000;
      const target: TelemetrySource = session.driverSlot.bleConnected
        ? 'BLE_VEHICLE_LINK'
        : 'DRIVER_PHONE';
      session.bleBridgedBy = session.driverSlot.bleConnected ? 'driver' : null;
      this.transitionSource(session, target, 'MANUAL_HANDOVER', now);
      this.broadcaster.emitToUser(bus.driverId, 'crew:promote-telemetry', {
        busId: bus.id,
        reason: 'MANUAL_HANDOVER',
        targetCadenceMs: 2000,
      });
    }

    return {
      ok: true,
      busId: bus.id,
      activeSource: session.activeSource,
      lockMode: session.lockMode,
      manualLockUntil: new Date(session.manualLockUntil).toISOString(),
    };
  }

  /** Evaluates silence timeouts across all tracked sessions (invoked by WatchdogService every 3s). */
  evaluateWatchdog(now = Date.now()): boolean {
    let changed = false;
    const silenceMs = this.silenceMs;
    const offlineMs = this.offlineMs;
    const fallbackOnOffline = this.config.get<string>('SIMULATOR_FALLBACK_ON_OFFLINE') === 'true';

    for (const session of this.sessions.values()) {
      if (session.activeSource === 'SIMULATOR') continue;

      // Expire stale BLE link > 12s
      if (session.activeSource === 'BLE_VEHICLE_LINK') {
        const slot = session.bleBridgedBy === 'driver' ? session.driverSlot : session.ticketerSlot;
        if (slot.bleConnected && now > slot.bleExpiresAt && now - slot.lastPingAt > this.bleLeaseTtlMs) {
          slot.bleConnected = false;
          slot.bleTrust = null;
          const degraded = session.bleBridgedBy === 'driver' ? 'DRIVER_PHONE' : 'TICKETER_FAILOVER';
          session.bleBridgedBy = null;
          this.transitionSource(session, degraded, 'BLE_LINK_LOST', now);
          changed = true;
        }
      }

      if (session.activeSource === 'HARDWARE_GPS') {
        const age = now - session.hardwareSlot.lastPingAt;
        if (age > silenceMs) {
          if (now - session.driverSlot.lastPingAt <= silenceMs) {
            this.transitionSource(session, 'DRIVER_PHONE', 'HARDWARE_OFFLINE', now);
            changed = true;
          } else if (this.isTicketerStandbyFresh(session, now)) {
            this.promoteTicketer(session, 'HARDWARE_OFFLINE', 'AUTO', now);
            changed = true;
          } else {
            changed = this.markStaleOrOffline(session, age, offlineMs, fallbackOnOffline, now) || changed;
          }
        }
        continue;
      }

      if (session.activeSource === 'DRIVER_PHONE') {
        const age = now - session.driverSlot.lastPingAt;
        const lowBatt = session.driverSlot.batteryPct !== null && session.driverSlot.batteryPct <= 10;
        const offlineSig = session.driverSlot.signalQuality === 'offline';

        if (age > silenceMs || lowBatt || offlineSig) {
          if (this.isTicketerStandbyFresh(session, now)) {
            const reason: FailoverReason = offlineSig
              ? 'SIGNAL_OFFLINE'
              : lowBatt
                ? 'LOW_BATTERY'
                : 'PING_SILENCE_TIMEOUT';
            this.promoteTicketer(session, reason, 'AUTO', now);
            changed = true;
          } else {
            changed = this.markStaleOrOffline(session, age, offlineMs, fallbackOnOffline, now) || changed;
          }
        }
        continue;
      }

      if (session.activeSource === 'TICKETER_FAILOVER') {
        const refTime = Math.max(session.ticketerSlot.lastPingAt, session.ticketerSlot.lastHeartbeatAt);
        const age = now - refTime;
        if (age > silenceMs) {
          changed = this.markStaleOrOffline(session, age, offlineMs, fallbackOnOffline, now) || changed;
        }
      }
    }

    if (changed) {
      this.broadcaster.emitToAdmin('admin:fleet-health', this.getFleetHealthSnapshot(now));
    }
    return changed;
  }

  getFleetHealthSnapshot(now = Date.now()): FleetHealthSnapshot {
    const allBuses = this.buses.findAll();
    const busesHealth: FleetBusHealth[] = allBuses.map((bus) => {
      const session = this.getOrCreateSession(bus.id, now);
      const pos = this.tracking.get(bus.id);
      const lastPingAgeMs = pos ? Math.max(0, now - new Date(pos.updatedAt).getTime()) : 0;

      const driverOnline =
        session.driverSlot.lastPingAt > 0 && now - session.driverSlot.lastPingAt <= this.silenceMs;
      const ticketerOnline =
        session.ticketerSlot.lastHeartbeatAt > 0 &&
        now - session.ticketerSlot.lastHeartbeatAt <= 30_000;

      return {
        busId: bus.id,
        plateNumber: bus.plateNumber,
        routeCode: bus.routeCode,
        direction: bus.direction,
        activeSource: session.activeSource,
        connectionHealth: session.connectionHealth,
        isSimulated: session.activeSource === 'SIMULATOR',
        lockMode: session.lockMode,
        lastPingAgeMs,
        deviationStatus: session.motion.currentDeviation,
        offRouteMeters: Math.round(session.motion.offRouteMeters),
        driver: {
          userId: bus.driverId,
          online: driverOnline,
          lastPingAgeMs:
            session.driverSlot.lastPingAt > 0 ? now - session.driverSlot.lastPingAt : null,
          batteryPct: session.driverSlot.batteryPct,
          signalQuality: session.driverSlot.signalQuality,
        },
        ticketer: {
          userId: bus.ticketerId,
          armed: session.ticketerSlot.armed,
          online: ticketerOnline,
          lastHeartbeatAgeMs:
            session.ticketerSlot.lastHeartbeatAt > 0
              ? now - session.ticketerSlot.lastHeartbeatAt
              : null,
          batteryPct: session.ticketerSlot.batteryPct,
          signalQuality: session.ticketerSlot.signalQuality,
        },
        bleLink: {
          beaconId: bus.bleBeaconId,
          connected:
            session.driverSlot.bleConnected || session.ticketerSlot.bleConnected,
          rssi: session.driverSlot.bleConnected
            ? session.driverSlot.bleRssi
            : session.ticketerSlot.bleRssi,
          bridgedBy: session.bleBridgedBy,
        },
        recentFailovers: [...session.recentFailovers],
      };
    });

    const summary = {
      totalBuses: busesHealth.length,
      liveHardware: busesHealth.filter((b) => b.activeSource === 'HARDWARE_GPS').length,
      liveBle: busesHealth.filter((b) => b.activeSource === 'BLE_VEHICLE_LINK').length,
      liveDriver: busesHealth.filter((b) => b.activeSource === 'DRIVER_PHONE').length,
      failoverTicketer: busesHealth.filter((b) => b.activeSource === 'TICKETER_FAILOVER').length,
      simulated: busesHealth.filter((b) => b.activeSource === 'SIMULATOR').length,
      staleOrOffline: busesHealth.filter(
        (b) => b.connectionHealth === 'STALE' || b.connectionHealth === 'OFFLINE',
      ).length,
      offRouteCount: busesHealth.filter((b) => b.deviationStatus !== 'ON_ROUTE').length,
    };

    return {
      generatedAt: new Date(now).toISOString(),
      summary,
      buses: busesHealth,
    };
  }

  getRecentAlerts(): FleetConnectionAlert[] {
    return [...this.alerts];
  }

  private assertCrewAccess(
    bus: Bus,
    user: JwtPayload,
    adminDefault: 'driver' | 'ticketer' = 'driver',
  ): 'driver' | 'ticketer' {
    if (bus.driverId === user.sub) return 'driver';
    if (bus.ticketerId === user.sub) return 'ticketer';
    if (user.role === Role.Admin) return adminDefault;
    throw new ForbiddenException('You are not assigned to this bus');
  }

  private isTicketerStandbyFresh(session: TelemetrySession, now: number): boolean {
    return (
      session.ticketerSlot.armed &&
      session.ticketerSlot.lastHeartbeatAt > 0 &&
      now - session.ticketerSlot.lastHeartbeatAt <= 30_000
    );
  }

  private promoteTicketer(
    session: TelemetrySession,
    reason: FailoverReason,
    lockMode: LockMode,
    now: number,
  ): void {
    const bus = this.buses.findOne(session.busId);
    session.lockMode = lockMode;
    session.bleBridgedBy = session.ticketerSlot.bleConnected ? 'ticketer' : null;
    this.transitionSource(session, 'TICKETER_FAILOVER', reason, now);

    this.broadcaster.emitToUser(bus.ticketerId, 'crew:promote-telemetry', {
      busId: bus.id,
      reason,
      targetCadenceMs: 2000,
    });
    this.broadcaster.emitToUser(bus.driverId, 'crew:standby-telemetry', {
      busId: bus.id,
      reason,
      targetCadenceMs: 10000,
    });
    this.emitAlert(
      session,
      'warning',
      'FAILOVER_DRIVER_TO_TICKETER',
      `Failover to Ticketer on ${bus.plateNumber} (${bus.routeCode}): ${reason}`,
      now,
    );
  }

  private transitionSource(
    session: TelemetrySession,
    nextSource: TelemetrySource,
    reason: FailoverReason,
    now: number,
  ): void {
    const previousSource = session.activeSource;
    session.activeSource = nextSource;
    session.connectionHealth =
      nextSource === 'SIMULATOR'
        ? 'SIMULATED'
        : nextSource === 'TICKETER_FAILOVER'
          ? 'DEGRADED'
          : 'LIVE';
    session.staleAlerted = false;
    session.offlineAlerted = false;

    if (previousSource !== nextSource) {
      session.recentFailovers.unshift({
        at: new Date(now).toISOString(),
        from: previousSource,
        to: nextSource,
        reason,
      });
      if (session.recentFailovers.length > 20) session.recentFailovers.pop();

      const payload = {
        busId: session.busId,
        plateNumber: session.plateNumber,
        routeCode: session.routeCode,
        previousSource,
        activeSource: nextSource,
        reason,
        isSimulated: nextSource === 'SIMULATOR',
        timestamp: new Date(now).toISOString(),
      };
      this.broadcaster.emitToRoute(session.routeCode, 'bus:telemetry-source-changed', payload);
      this.broadcaster.emitToAdmin('bus:telemetry-source-changed', payload);
    }
  }

  private markStaleOrOffline(
    session: TelemetrySession,
    ageMs: number,
    offlineMs: number,
    fallbackOnOffline: boolean,
    now: number,
  ): boolean {
    if (ageMs >= offlineMs) {
      if (fallbackOnOffline) {
        this.transitionSource(session, 'SIMULATOR', 'PING_SILENCE_TIMEOUT', now);
        return true;
      }
      if (session.connectionHealth !== 'OFFLINE') {
        session.connectionHealth = 'OFFLINE';
        const existing = this.tracking.get(session.busId);
        if (existing) {
          const updated = this.tracking.update({
            ...existing,
            connectionHealth: 'OFFLINE',
            lastPingAgeMs: Math.round(ageMs),
          });
          this.broadcaster.broadcastPosition(updated);
        }
        if (!session.offlineAlerted) {
          session.offlineAlerted = true;
          this.emitAlert(
            session,
            'critical',
            'BUS_OFFLINE',
            `Bus ${session.plateNumber} (${session.routeCode}) offline (> ${Math.round(offlineMs / 1000)}s without telemetry)`,
            now,
          );
        }
        return true;
      }
      return false;
    }

    if (session.connectionHealth !== 'STALE') {
      session.connectionHealth = 'STALE';
      const existing = this.tracking.get(session.busId);
      if (existing) {
        const updated = this.tracking.update({
          ...existing,
          connectionHealth: 'STALE',
          lastPingAgeMs: Math.round(ageMs),
        });
        this.broadcaster.broadcastPosition(updated);
      }
      if (!session.staleAlerted) {
        session.staleAlerted = true;
        this.emitAlert(
          session,
          'warning',
          'BUS_STALE',
          `Bus ${session.plateNumber} (${session.routeCode}) telemetry stale (> ${Math.round(this.silenceMs / 1000)}s)`,
          now,
        );
      }
      return true;
    }
    return false;
  }

  private applyMotionUpdate(
    bus: Bus,
    session: TelemetrySession,
    input: {
      lat: number;
      lng: number;
      speedMps?: number;
      headingDeg?: number;
      signalQuality: SignalQuality;
      crowdLevel?: 'low' | 'medium' | 'full';
      now: number;
      clampBackward: boolean;
    },
  ): BusPosition {
    const { now } = input;
    const route = this.routes.findOne(bus.routeId);
    const motion = session.motion;
    const dtSec = motion.lastRealAt > 0 ? Math.max(0.1, (now - motion.lastPingAt) / 1000) : 2.0;

    const currPoint: PathPoint = { lat: input.lat, lng: input.lng };
    let rawSpeedMps = input.speedMps;
    if (rawSpeedMps === undefined) {
      rawSpeedMps =
        motion.lastRealPoint && dtSec <= 30
          ? haversineMeters(motion.lastRealPoint, currPoint) / dtSec
          : motion.smoothedSpeedMps;
    }

    // EMA speed smoothing (tau = 12s)
    if (rawSpeedMps >= 1.5) {
      const alpha = 1 - Math.exp(-Math.min(dtSec, 30) / 12);
      motion.smoothedSpeedMps = alpha * rawSpeedMps + (1 - alpha) * motion.smoothedSpeedMps;
      motion.lastMovingAt = now;
      motion.dwellStartAt = null;
    } else {
      if (motion.dwellStartAt === null) motion.dwellStartAt = now;
      if (now - motion.lastMovingAt > 90_000) {
        motion.smoothedSpeedMps = Math.max(2.5, motion.smoothedSpeedMps * 0.85 + 2.5 * 0.15);
      }
    }

    const stationaryLong = now - motion.lastMovingAt > 90_000;
    const effectiveSpeed = stationaryLong
      ? 2.5
      : Math.max(3.0, Math.min(16.7, motion.smoothedSpeedMps));

    let path = this.tracking.getDirectionalPath(route, bus.direction);
    const expectedProgressM = motion.progressM + effectiveSpeed * Math.min(dtSec, 10);
    let snap = snapToPath(path, currPoint, {
      headingDeg: input.headingDeg ?? null,
      lastSegIdx: motion.lastSegIdx,
      expectedProgressM,
    });

    // Terminal turnaround detection near end of directional path
    let turnedAround = false;
    let turningAroundOppAligned = false;
    const inTerminalZone =
      path.total - snap.progressM <= 220 ||
      (motion.turnaroundStreak > 0 && path.total - snap.progressM <= 450);

    if (inTerminalZone) {
      const opposite: BusDirection = bus.direction === 'outbound' ? 'inbound' : 'outbound';
      const oppPath = this.tracking.getDirectionalPath(route, opposite);
      const oppSnap = snapToPath(oppPath, currPoint, { headingDeg: input.headingDeg ?? null });
      const oppAligned =
        rawSpeedMps > 2.5 &&
        oppSnap.offRouteMeters < 40 &&
        oppSnap.headingDeltaDeg !== null &&
        oppSnap.headingDeltaDeg < 45;

      turningAroundOppAligned = oppAligned;
      motion.turnaroundStreak = oppAligned ? motion.turnaroundStreak + 1 : 0;
      const dwelledAtTerminal =
        rawSpeedMps < 1.5 &&
        motion.dwellStartAt !== null &&
        now - motion.dwellStartAt >= 20_000 &&
        oppSnap.offRouteMeters < 60;

      if (motion.turnaroundStreak >= 3 || dwelledAtTerminal) {
        const previousDirection = bus.direction;
        this.buses.setDirection(bus.id, opposite);
        session.direction = opposite;
        path = oppPath;
        snap = oppSnap;
        motion.turnaroundStreak = 0;
        motion.dwellStartAt = null;
        motion.wrongDirStreak = 0;
        turnedAround = true;

        this.broadcaster.emitToRoute(route.code, 'bus:direction-changed', {
          busId: bus.id,
          routeCode: route.code,
          previousDirection,
          direction: opposite,
          timestamp: new Date(now).toISOString(),
        });
      }
    } else {
      motion.turnaroundStreak = 0;
    }

    let finalProgressM = snap.progressM;
    if (!turnedAround && input.clampBackward && finalProgressM < motion.progressM - 25) {
      finalProgressM = motion.progressM;
    }

    motion.lastSegIdx = snap.segIdx;
    motion.progressM = finalProgressM;
    motion.lastPingAt = now;
    motion.lastRealPoint = currPoint;
    motion.lastRealAt = now;
    motion.offRouteMeters = snap.offRouteMeters;

    // Off-route & wrong-direction 3-ping confirmation
    motion.offRouteStreak = snap.offRouteMeters > 80 ? motion.offRouteStreak + 1 : 0;
    motion.wrongDirStreak =
      !turningAroundOppAligned &&
      !turnedAround &&
      snap.headingDeltaDeg !== null &&
      snap.headingDeltaDeg > 120 &&
      rawSpeedMps > 2.5
        ? motion.wrongDirStreak + 1
        : 0;

    const prevDeviation = motion.currentDeviation;
    if (motion.wrongDirStreak >= 3) {
      motion.currentDeviation = 'WRONG_DIRECTION';
    } else if (motion.offRouteStreak >= 3) {
      motion.currentDeviation = 'OFF_ROUTE';
    } else {
      motion.currentDeviation = 'ON_ROUTE';
    }

    if (motion.currentDeviation !== prevDeviation) {
      if (motion.currentDeviation === 'OFF_ROUTE') {
        this.emitAlert(
          session,
          'warning',
          'OFF_ROUTE_DEVIATION',
          `Bus ${bus.plateNumber} (${route.code}) is ${Math.round(snap.offRouteMeters)}m off route`,
          now,
        );
      } else if (motion.currentDeviation === 'WRONG_DIRECTION') {
        this.emitAlert(
          session,
          'warning',
          'WRONG_DIRECTION',
          `Bus ${bus.plateNumber} (${route.code}) heading opposite to ${bus.direction} direction`,
          now,
        );
      }
    }

    const { geofenceStatus, nextStop } = classifyNextStop(
      path,
      finalProgressM,
      snap.snappedPoint,
      effectiveSpeed,
    );

    if (nextStop && (geofenceStatus === 'APPROACHING' || geofenceStatus === 'AT_STOP')) {
      const notifyKey = `${nextStop.id}:${geofenceStatus}`;
      if (motion.lastNotifiedStopKey !== notifyKey) {
        motion.lastNotifiedStopKey = notifyKey;
        this.broadcaster.emitToRoute(route.code, 'bus:stop-approach', {
          busId: bus.id,
          plateNumber: bus.plateNumber,
          routeCode: route.code,
          direction: bus.direction,
          stopId: nextStop.id,
          stopName: nextStop.name,
          status: geofenceStatus,
          distanceMeters: nextStop.distanceMeters,
          etaSeconds: nextStop.etaSeconds,
          bannerText:
            geofenceStatus === 'AT_STOP'
              ? `Arrived at ${nextStop.name}`
              : `Next stop: ${nextStop.name} · Stopping soon`,
        });
      }
    }

    if (session.activeSource === 'TICKETER_FAILOVER') {
      session.connectionHealth = 'DEGRADED';
    } else if (input.signalQuality === 'poor') {
      session.connectionHealth = 'DEGRADED';
    } else {
      session.connectionHealth = 'LIVE';
    }

    this.buses.setStatus(bus.id, 'active');

    const position: BusPosition = {
      busId: bus.id,
      plateNumber: bus.plateNumber,
      routeCode: route.code,
      direction: bus.direction,
      lat: Number(snap.snappedPoint.lat.toFixed(6)),
      lng: Number(snap.snappedPoint.lng.toFixed(6)),
      speedMps: Number(rawSpeedMps.toFixed(2)),
      progressM: Number(finalProgressM.toFixed(1)),
      updatedAt: new Date(now).toISOString(),
      source: session.activeSource,
      isSimulated: false,
      connectionHealth: session.connectionHealth,
      headingDeg:
        input.headingDeg !== undefined ? input.headingDeg : Number(snap.segmentBearingDeg.toFixed(1)),
      smoothedSpeedMps: Number(motion.smoothedSpeedMps.toFixed(2)),
      offRouteMeters: Math.round(snap.offRouteMeters),
      deviationStatus: motion.currentDeviation,
      geofenceStatus,
      nextStop,
      lastPingAgeMs: 0,
      crowdLevel: input.crowdLevel ?? this.tracking.get(bus.id)?.crowdLevel,
    };

    this.tracking.update(position);
    this.broadcaster.broadcastPosition(position);
    const mappedCrowd =
      position.crowdLevel === 'full' ? 'high' : position.crowdLevel;
    this.mlEta?.recordTelemetryUpdate({
      busId: bus.id,
      routeCode: route.code,
      operator: route.operator,
      direction: bus.direction,
      lat: snap.snappedPoint.lat,
      lng: snap.snappedPoint.lng,
      speedMps: rawSpeedMps,
      progressM: finalProgressM,
      timestampMs: now,
      crowdLevel: mappedCrowd,
      pathStops: path.stops,
    });
    return position;
  }

  private emitAlert(
    session: TelemetrySession,
    severity: 'info' | 'warning' | 'critical',
    code: FleetAlertCode,
    message: string,
    now: number,
  ): void {
    const alert: FleetConnectionAlert = {
      id: randomUUID(),
      severity,
      code,
      busId: session.busId,
      plateNumber: session.plateNumber,
      routeCode: session.routeCode,
      message,
      createdAt: new Date(now).toISOString(),
    };
    this.alerts.unshift(alert);
    if (this.alerts.length > 50) this.alerts.pop();
    this.broadcaster.emitToAdmin('admin:connection-alert', alert);
    this.logger.log(`[${severity.toUpperCase()}] ${code}: ${message}`);
  }
}
