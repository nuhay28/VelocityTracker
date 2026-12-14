import { ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'crypto';
import { BusesService } from '../buses/buses.service.js';
import { Role } from '../common/enums/role.enum.js';
import { RoutesService } from '../routes/routes.service.js';
import { UploadsService } from '../uploads/uploads.service.js';
import { UsersService } from '../users/users.service.js';
import { pointAt, headingAt } from './path.util.js';
import { TelemetryService } from './telemetry.service.js';
import type { TrackingBroadcaster } from './tracking.broadcaster.js';
import { TrackingService } from './tracking.service.js';

function createConfig(overrides: Record<string, string> = {}): ConfigService {
  const defaults: Record<string, string> = {
    TELEMETRY_SILENCE_MS: '15000',
    TELEMETRY_OFFLINE_MS: '60000',
    BLE_LEASE_TTL_MS: '12000',
    STOP_DWELL_SECONDS: '20',
    FAILBACK_MIN_SPAN_MS: '8000',
    DEVICE_INGEST_SECRET: 'test-secret',
    ...overrides,
  };
  return new ConfigService(defaults);
}

describe('TelemetryService (Multi-Source, BLE, Failover & Anti-Teleportation)', () => {
  let routes: RoutesService;
  let users: UsersService;
  let buses: BusesService;
  let tracking: TrackingService;
  let broadcaster: TrackingBroadcaster;
  let emitToUserMock: ReturnType<typeof vi.fn>;
  let telemetry: TelemetryService;
  let driverId: string;
  let ticketerId: string;
  let busId: string;

  beforeEach(() => {
    const config = createConfig();
    routes = new RoutesService();
    users = new UsersService(new UploadsService());
    buses = new BusesService(routes, users);
    tracking = new TrackingService(routes, config);
    emitToUserMock = vi.fn();
    broadcaster = {
      setServer: vi.fn(),
      broadcastPosition: vi.fn(),
      emitToRoute: vi.fn(),
      emitToUser: emitToUserMock,
      emitToAdmin: vi.fn(),
    } as unknown as TrackingBroadcaster;
    telemetry = new TelemetryService(config, routes, buses, tracking, broadcaster);

    const driver = users.create({
      name: 'Driver 56',
      email: 'driver@test.et',
      passwordHash: 'hash',
      role: Role.Driver,
    });
    const ticketer = users.create({
      name: 'Ticketer 56',
      email: 'ticketer@test.et',
      passwordHash: 'hash',
      role: Role.Ticketer,
    });
    driverId = driver.id;
    ticketerId = ticketer.id;

    const bus = buses.findByPlate('AA-56001');
    if (!bus) throw new Error('AA-56001 missing');
    buses.assignDriver(bus.id, driverId);
    buses.assignTicketer(bus.id, ticketerId);
    busId = bus.id;
  });

  it('rejects low-accuracy (>100m), teleportation spikes (>33.3 m/s), accepts indoor 85m A-GPS, and preserves live position on backfill', () => {
    const route = routes.findOne('AB056');
    const path = tracking.getDirectionalPath(route, 'outbound');
    const p1 = pointAt(path, 500);
    const p2 = pointAt(path, 520);
    const pFar = pointAt(path, 3500);

    const driverUser = { sub: driverId, role: Role.Driver };
    const t0 = 1_700_000_000_000;

    const ok = telemetry.ingestCrewPing(driverUser, { busId, lat: p1.lat, lng: p1.lng, accuracyMeters: 10 }, t0);
    expect(ok.accepted).toBe(true);
    expect(ok.activeSource).toBe('DRIVER_PHONE');

    const indoorOk = telemetry.ingestCrewPing(
      driverUser,
      { busId, lat: p2.lat, lng: p2.lng, accuracyMeters: 85 },
      t0 + 1000,
    );
    expect(indoorOk.accepted).toBe(true);

    const badAcc = telemetry.ingestCrewPing(
      driverUser,
      { busId, lat: pFar.lat, lng: pFar.lng, accuracyMeters: 120 },
      t0 + 2000,
    );
    expect(badAcc.accepted).toBe(false);
    expect(badAcc.reason).toBe('LOW_ACCURACY');

    // 3000m in 2 seconds = 1500 m/s >> 33.3 m/s
    const spike = telemetry.ingestCrewPing(
      driverUser,
      { busId, lat: pFar.lat, lng: pFar.lng, accuracyMeters: 8 },
      t0 + 2000,
    );
    expect(spike.accepted).toBe(false);
    expect(spike.reason).toBe('TELEPORT_SPIKE');

    const backfill = telemetry.ingestCrewPing(
      driverUser,
      { busId, lat: p1.lat, lng: p1.lng, backfill: true },
      t0 + 4000,
    );
    expect(backfill.accepted).toBe(true);
    expect(backfill.mode).toBe('backfill');
  });

  it('completes Web Bluetooth challenge-response pairing with valid hex UUIDs and upgrades lease to BLE_VEHICLE_LINK', () => {
    const driverUser = { sub: driverId, role: Role.Driver };
    const challenge = telemetry.createBleChallenge(busId, driverUser, 1000);
    expect(challenge.expectedBeaconId).toBe('VT-BLE-5601');
    const hexUuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    expect(challenge.serviceUuid).toMatch(hexUuidRe);
    expect(challenge.characteristics.info).toMatch(hexUuidRe);
    expect(challenge.characteristics.nonce).toMatch(hexUuidRe);
    expect(challenge.characteristics.signature).toMatch(hexUuidRe);

    const sig = createHmac('sha256', 'test-secret').update(challenge.nonce).digest('hex');
    const paired = telemetry.pairBle(
      {
        busId,
        challengeId: challenge.challengeId,
        beaconId: 'VT-BLE-5601',
        rssi: -64,
        signature: sig,
      },
      driverUser,
      2000,
    );

    expect(paired.paired).toBe(true);
    expect(paired.bleTrust).toBe('cryptographic');
    expect(paired.activeSource).toBe('BLE_VEHICLE_LINK');
  });

  it('blocks distant takeover after signatureless passive_rssi BLE pairing while permitting cryptographic BLE takeover', () => {
    const route = routes.findOne('AB056');
    const path = tracking.getDirectionalPath(route, 'outbound');
    const driverUser = { sub: driverId, role: Role.Driver };
    const ticketerUser = { sub: ticketerId, role: Role.Ticketer };
    const t0 = 1_700_000_000_000;
    const p0 = pointAt(path, 1200);

    telemetry.ingestCrewPing(driverUser, { busId, lat: p0.lat, lng: p0.lng }, t0);

    const ch1 = telemetry.createBleChallenge(busId, ticketerUser, t0 + 1000);
    const passivePair = telemetry.pairBle(
      {
        busId,
        challengeId: ch1.challengeId,
        beaconId: 'VT-BLE-5601',
        rssi: -68,
      },
      ticketerUser,
      t0 + 2000,
    );
    expect(passivePair.bleTrust).toBe('passive_rssi');

    expect(() =>
      telemetry.takeover(
        ticketerUser,
        { busId, lat: p0.lat + 0.09, lng: p0.lng + 0.09, bleConnected: true },
        t0 + 3000,
      ),
    ).toThrow('TAKEOVER_LOCATION_MISMATCH');

    const ch2 = telemetry.createBleChallenge(busId, ticketerUser, t0 + 4000);
    const cryptoSig = createHmac('sha256', 'test-secret').update(ch2.nonce).digest('hex');
    const cryptoPair = telemetry.pairBle(
      {
        busId,
        challengeId: ch2.challengeId,
        beaconId: 'VT-BLE-5601',
        rssi: -58,
        signature: cryptoSig,
      },
      ticketerUser,
      t0 + 5000,
    );
    expect(cryptoPair.bleTrust).toBe('cryptographic');

    const okTakeover = telemetry.takeover(
      ticketerUser,
      { busId, bleConnected: true },
      t0 + 6000,
    );
    expect(okTakeover.activeSource).toBe('TICKETER_FAILOVER');
  });

  it('automatically fails over from Driver to armed Ticketer on >15s silence and recovers cleanly without teleportation', () => {
    const route = routes.findOne('AB056');
    const path = tracking.getDirectionalPath(route, 'outbound');
    const driverUser = { sub: driverId, role: Role.Driver };
    const ticketerUser = { sub: ticketerId, role: Role.Ticketer };
    const t0 = 1_700_000_000_000;

    const p0 = pointAt(path, 1000);
    telemetry.ingestCrewPing(driverUser, { busId, lat: p0.lat, lng: p0.lng, batteryPct: 80 }, t0);
    telemetry.ingestHeartbeat(ticketerUser, { busId, armed: true, batteryPct: 90 }, t0 + 1000);

    // Watchdog runs at t0 + 16s -> driver silent > 15s -> TICKETER_FAILOVER
    const changed = telemetry.evaluateWatchdog(t0 + 16_000);
    expect(changed).toBe(true);
    const session = telemetry.getOrCreateSession(busId);
    expect(session.activeSource).toBe('TICKETER_FAILOVER');
    expect(emitToUserMock).toHaveBeenCalledWith(
      ticketerId,
      'crew:promote-telemetry',
      expect.objectContaining({ busId }),
    );

    // Ticketer advances the bus to 2000m
    const pTicketer = pointAt(path, 2000);
    const tickUpdate = telemetry.ingestCrewPing(
      ticketerUser,
      { busId, lat: pTicketer.lat, lng: pTicketer.lng, batteryPct: 88 },
      t0 + 18_000,
    );
    expect(tickUpdate.accepted).toBe(true);
    expect(tickUpdate.position?.source).toBe('TICKETER_FAILOVER');

    // Driver comes back online with stale GPS 400m behind -> anti-teleport guard rejects
    const pStaleDriver = pointAt(path, 1600);
    const failbackRejected = telemetry.ingestCrewPing(
      driverUser,
      { busId, lat: pStaleDriver.lat, lng: pStaleDriver.lng, batteryPct: 50, signalQuality: 'good' },
      t0 + 20_000,
    );
    expect(failbackRejected.accepted).toBe(false);
    expect(failbackRejected.reason).toBe('FAILBACK_ANTI_TELEPORT_WAIT');
    expect(session.activeSource).toBe('TICKETER_FAILOVER');

    // Driver converges within <=80m and sends 3 healthy pings over >= 8s
    const pConverged1 = pointAt(path, 2020);
    const pConverged2 = pointAt(path, 2035);
    const pConverged3 = pointAt(path, 2050);

    // Ping 1 within <=80m starts the 3-ping healthy streak at t0 + 25s
    const r1 = telemetry.ingestCrewPing(
      driverUser,
      { busId, lat: pConverged1.lat, lng: pConverged1.lng, batteryPct: 50, signalQuality: 'good' },
      t0 + 25_000,
    );
    expect(r1.accepted).toBe(false);
    expect(r1.reason).toBe('FAILBACK_WARMING_UP');

    // Ping 2 (streak=2, < 8s span)
    const r2 = telemetry.ingestCrewPing(
      driverUser,
      { busId, lat: pConverged2.lat, lng: pConverged2.lng, batteryPct: 50, signalQuality: 'good' },
      t0 + 29_000,
    );
    expect(r2.accepted).toBe(false);
    expect(r2.reason).toBe('FAILBACK_WARMING_UP');

    // Ping 3 (streak=3, span = 10s >= 8s) -> clean failback to DRIVER_PHONE!
    const r3 = telemetry.ingestCrewPing(
      driverUser,
      { busId, lat: pConverged3.lat, lng: pConverged3.lng, batteryPct: 50, signalQuality: 'good' },
      t0 + 35_000,
    );
    expect(r3.accepted).toBe(true);
    expect(r3.activeSource).toBe('DRIVER_PHONE');
    expect(r3.position?.progressM).toBeGreaterThanOrEqual(2000);
  });

  it('triggers immediate failover on <=10% driver battery and rejects spoofed remote takeovers', () => {
    const route = routes.findOne('AB056');
    const path = tracking.getDirectionalPath(route, 'outbound');
    const driverUser = { sub: driverId, role: Role.Driver };
    const ticketerUser = { sub: ticketerId, role: Role.Ticketer };
    const t0 = 1_700_000_000_000;

    const p0 = pointAt(path, 1500);
    telemetry.ingestCrewPing(driverUser, { busId, lat: p0.lat, lng: p0.lng, batteryPct: 40 }, t0);
    telemetry.ingestHeartbeat(ticketerUser, { busId, armed: true, batteryPct: 80 }, t0 + 1000);

    // Spoofed takeover 5 km away
    expect(() =>
      telemetry.takeover(
        ticketerUser,
        { busId, lat: p0.lat + 0.05, lng: p0.lng + 0.05 },
        t0 + 2000,
      ),
    ).toThrow(ForbiddenException);

    // Driver drops to 10% battery -> immediate failover
    const lowBatt = telemetry.ingestCrewPing(
      driverUser,
      { busId, lat: p0.lat, lng: p0.lng, batteryPct: 10 },
      t0 + 4000,
    );
    expect(lowBatt.activeSource).toBe('TICKETER_FAILOVER');

    // Hardware GPS overrides everything (priority 1)
    const hw = telemetry.ingestHardwarePing(
      { hardwareDeviceId: 'VT-HW-5601', lat: p0.lat, lng: p0.lng, speedMps: 6 },
      t0 + 6000,
    );
    expect(hw.activeSource).toBe('HARDWARE_GPS');
    expect(hw.position?.isSimulated).toBe(false);
  });

  it('detects OFF_ROUTE (>80m for 3 pings) and terminal turnaround', () => {
    const route = routes.findOne('AB056');
    const outPath = tracking.getDirectionalPath(route, 'outbound');
    const inPath = tracking.getDirectionalPath(route, 'inbound');
    const driverUser = { sub: driverId, role: Role.Driver };
    const t0 = 1_700_000_000_000;

    // 3 pings > 200m off route
    const onRoutePt = pointAt(outPath, 2000);
    for (let i = 0; i < 3; i++) {
      const res = telemetry.ingestCrewPing(
        driverUser,
        { busId, lat: onRoutePt.lat, lng: onRoutePt.lng + 0.003 + i * 0.0001, speedMps: 4 },
        t0 + i * 3000,
      );
      if (i === 2) {
        expect(res.position?.deviationStatus).toBe('OFF_ROUTE');
        expect(res.position?.offRouteMeters).toBeGreaterThan(80);
      }
    }

    // Advance timestamp by 35 minutes so approaching terminus isn't a >120km/h teleport jump
    const tTurn = t0 + 2_100_000;
    const endPt = pointAt(outPath, outPath.total - 50);
    telemetry.ingestCrewPing(
      driverUser,
      { busId, lat: endPt.lat, lng: endPt.lng, speedMps: 4 },
      tTurn,
    );
    for (let i = 0; i < 3; i++) {
      const offset = 60 + i * 25;
      const pt = pointAt(inPath, offset);
      const res = telemetry.ingestCrewPing(
        driverUser,
        {
          busId,
          lat: pt.lat,
          lng: pt.lng,
          speedMps: 5,
          headingDeg: headingAt(inPath, offset) ?? 0,
        },
        tTurn + 4000 + i * 3000,
      );
      if (i === 2) {
        expect(res.position?.direction).toBe('inbound');
      }
    }
  });

  it('replays backfill pings through MlEtaService with preserved timestamps without broadcasting', () => {
    const mlMock = { recordTelemetryUpdate: vi.fn() };
    const telemetryWithMl = new TelemetryService(
      createConfig(),
      routes,
      buses,
      tracking,
      broadcaster,
      mlMock as never,
    );
    const route = routes.findOne('AB056');
    const path = tracking.getDirectionalPath(route, 'outbound');
    const driverUser = { sub: driverId, role: Role.Driver };
    const t0 = 1_700_000_000_000;
    const p1 = pointAt(path, 400);

    const res = telemetryWithMl.ingestCrewPing(
      driverUser,
      { busId, lat: p1.lat, lng: p1.lng, speedMps: 5.5, backfill: true },
      t0 - 25_000,
    );
    expect(res.accepted).toBe(true);
    expect(res.mode).toBe('backfill');
    expect(mlMock.recordTelemetryUpdate).toHaveBeenCalledTimes(1);
    expect(mlMock.recordTelemetryUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        busId,
        routeCode: route.code,
        timestampMs: t0 - 25_000,
      }),
    );
  });
});
