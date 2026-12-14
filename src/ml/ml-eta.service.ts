import { Injectable, Logger, NotFoundException, OnModuleInit, Optional } from '@nestjs/common';
import { randomUUID } from 'crypto';
import type { BusDirection } from '../buses/bus.interface.js';
import { haversineMeters } from '../common/utils/geo.util.js';
import type { CorridorSegment } from '../graph/graph.interface.js';
import { GraphService, makeSegmentId } from '../graph/graph.service.js';
import type { Stop } from '../routes/route.interface.js';
import { RoutesService } from '../routes/routes.service.js';
import type { PredictEtaQueryDto } from './dto/predict-eta-query.dto.js';
import { MlSidecarBridge } from './ml-sidecar.bridge.js';
import type {
  CongestionLevel,
  CrowdLevel,
  DayType,
  EtaModelKind,
  HeatmapSlot24h,
  MlModelSummary,
  MlStatusResponse,
  ModelTrainingRun,
  PeakVsMiddaySample,
  PredictRouteEtaResponse,
  RouteEtaStopPrediction,
  SegmentHeatmapResponse,
  SegmentObservation,
  SegmentTimeProfile,
} from './ml.interface.js';
import {
  fitBaggedEnsemble,
  predictBaggedEnsemble,
  type RegressionNode,
  type TrainingSample,
} from './tree-ensemble.util.js';

const MODEL_RANK: Record<EtaModelKind, number> = {
  ml: 3,
  ewma: 2,
  kinematic: 1,
};

export interface TelemetryMotionEvent {
  busId: string;
  routeCode: string;
  operator: string;
  direction: BusDirection;
  lat: number;
  lng: number;
  speedMps: number;
  progressM: number;
  timestampMs: number;
  crowdLevel?: CrowdLevel;
  pathStops: Array<Stop & { offsetM: number }>;
}

interface BusGeofenceTracker {
  routeCode: string;
  direction: BusDirection;
  inStopId: string | null;
  arrivedAtMs: number | null;
  lastDepartedStopId: string | null;
  lastDepartedAtMs: number | null;
  lastObservationId: string | null;
}

const MAX_OBSERVATIONS = 20_000;
const EWMA_ALPHA = 0.25;
const BASELINE_FREE_SPEED_MPS = 5.5;
const FEATURE_NAMES = [
  'distanceMeters',
  'sinSlot',
  'cosSlot',
  'isPeakHour',
  'isWeekend',
  'crowdNumeric',
  'slotEwmaSec',
  'rolling30MinRatio',
  'elevationGainM',
];

function isPeakSlot(slot: number): boolean {
  return (slot >= 28 && slot <= 38) || (slot >= 66 && slot <= 78);
}

function getDayType(dayOfWeek: number): DayType {
  return dayOfWeek === 0 || dayOfWeek === 6 ? 'weekend' : 'weekday';
}

function crowdToNum(crowd: CrowdLevel): number {
  if (crowd === 'high') return 2;
  if (crowd === 'low') return 0;
  return 1;
}

function getSlot15Min(timestampMs: number): number {
  const d = new Date(timestampMs);
  return Math.min(95, d.getHours() * 4 + Math.floor(d.getMinutes() / 15));
}

function seededNoise(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

@Injectable()
export class MlEtaService implements OnModuleInit {
  private readonly logger = new Logger(MlEtaService.name);
  private readonly observations: SegmentObservation[] = [];
  private readonly observationById = new Map<string, SegmentObservation>();
  private readonly profiles = new Map<string, SegmentTimeProfile>();
  private readonly busTrackers = new Map<string, BusGeofenceTracker>();
  private readonly rollingSegmentObs = new Map<
    string,
    Array<{ atMs: number; ratio: number }>
  >();

  private travelTrees: RegressionNode[] = [];
  private dwellTrees: RegressionNode[] = [];
  private activeModel: MlModelSummary | null = null;
  private readonly modelHistory: ModelTrainingRun[] = [];
  private modelVersionSeq = 0;
  private seeded = false;

  constructor(
    private readonly routes: RoutesService,
    private readonly graph: GraphService,
    @Optional() private readonly sidecar?: MlSidecarBridge,
  ) {}

  onModuleInit(): void {
    if (!this.seeded) {
      this.seeded = true;
      this.replayTrainingWeek(7);
    }
  }

  /** Automatic Stop Geofence Recorder called on live bus motion updates. */
  recordTelemetryUpdate(event: TelemetryMotionEvent): SegmentObservation | null {
    if (event.pathStops.length < 2) return null;

    let tracker = this.busTrackers.get(event.busId);
    if (
      !tracker ||
      tracker.routeCode !== event.routeCode ||
      tracker.direction !== event.direction
    ) {
      tracker = {
        routeCode: event.routeCode,
        direction: event.direction,
        inStopId: null,
        arrivedAtMs: null,
        lastDepartedStopId: null,
        lastDepartedAtMs: null,
        lastObservationId: null,
      };
      this.busTrackers.set(event.busId, tracker);
    }

    const pos = { lat: event.lat, lng: event.lng };

    // Handle exiting current stop geofence (> 30m with speed > 1.4 m/s)
    if (tracker.inStopId) {
      const currentStop = event.pathStops.find((s) => s.id === tracker.inStopId);
      const distOut = currentStop ? haversineMeters(pos, currentStop) : Number.POSITIVE_INFINITY;
      if (distOut > 30 && event.speedMps > 1.4) {
        const dwellTimeSec = Math.max(
          0,
          Math.min(300, (event.timestampMs - (tracker.arrivedAtMs ?? event.timestampMs)) / 1000),
        );
        if (tracker.lastObservationId) {
          const prevObs = this.observationById.get(tracker.lastObservationId);
          if (prevObs) {
            prevObs.dwellTimeSec = Number(dwellTimeSec.toFixed(1));
            this.updateProfileEwma(
              prevObs.segmentId,
              getDayType(prevObs.dayOfWeek),
              prevObs.timeSlot15Min,
              prevObs.travelTimeSec,
              dwellTimeSec,
              event.timestampMs,
              false,
            );
          }
        }
        tracker.lastDepartedStopId = tracker.inStopId;
        tracker.lastDepartedAtMs = event.timestampMs;
        tracker.inStopId = null;
        tracker.arrivedAtMs = null;
      }
    }

    // Check entering a stop geofence (<= 30m)
    let enteredStop: (Stop & { offsetM: number }) | null = null;
    let bestStopDist = Number.POSITIVE_INFINITY;
    for (const stop of event.pathStops) {
      const d = haversineMeters(pos, stop);
      if (d <= 30 && d < bestStopDist) {
        bestStopDist = d;
        enteredStop = stop;
      }
    }

    if (!enteredStop || tracker.inStopId === enteredStop.id) {
      return null;
    }

    tracker.inStopId = enteredStop.id;
    tracker.arrivedAtMs = event.timestampMs;

    if (!tracker.lastDepartedStopId || !tracker.lastDepartedAtMs) {
      return null;
    }
    if (tracker.lastDepartedStopId === enteredStop.id) {
      return null;
    }

    const segmentId = makeSegmentId(tracker.lastDepartedStopId, enteredStop.id);
    const segment = this.graph.getSegment(segmentId);
    if (!segment) return null;

    const travelTimeSec = (event.timestampMs - tracker.lastDepartedAtMs) / 1000;
    if (travelTimeSec < 5 || travelTimeSec > 3600) return null;
    const impliedSpeed = segment.distanceMeters / travelTimeSec;
    if (impliedSpeed > 25) return null; // anomaly filter (>90 km/h)

    const d = new Date(event.timestampMs);
    const dayOfWeek = d.getDay();
    const slot = getSlot15Min(event.timestampMs);
    const dayType = getDayType(dayOfWeek);
    const baselineSec = Math.max(10, segment.distanceMeters / BASELINE_FREE_SPEED_MPS);
    const upstreamRatio = Number((travelTimeSec / baselineSec).toFixed(3));

    const obs: SegmentObservation = {
      id: randomUUID(),
      segmentId,
      routeCode: event.routeCode,
      operator: event.operator,
      busId: event.busId,
      departedAt: tracker.lastDepartedAtMs,
      arrivedAt: event.timestampMs,
      travelTimeSec: Number(travelTimeSec.toFixed(1)),
      dwellTimeSec: 18,
      timeSlot15Min: slot,
      dayOfWeek,
      crowdLevel: event.crowdLevel ?? (isPeakSlot(slot) ? 'high' : 'medium'),
      upstreamRatio,
    };

    this.pushObservation(obs);
    this.updateProfileEwma(segmentId, dayType, slot, obs.travelTimeSec, obs.dwellTimeSec, event.timestampMs, true);
    this.recordRollingRatio(segmentId, event.timestampMs, upstreamRatio);
    tracker.lastObservationId = obs.id;

    const fromStopObj = event.pathStops.find((s) => s.id === tracker.lastDepartedStopId);
    void this.sidecar?.recordObservation({
      segmentId,
      fromStop: fromStopObj
        ? { id: fromStopObj.id, lat: fromStopObj.lat, lng: fromStopObj.lng }
        : undefined,
      toStop: { id: enteredStop.id, lat: enteredStop.lat, lng: enteredStop.lng },
      busNumber: event.routeCode,
      departedAtIso: new Date(tracker.lastDepartedAtMs).toISOString(),
      arrivedAtIso: new Date(event.timestampMs).toISOString(),
      travelTimeSec: obs.travelTimeSec,
      dwellTimeSec: obs.dwellTimeSec,
      crowdLevel: obs.crowdLevel,
      upstreamRatio: obs.upstreamRatio,
    });

    return obs;
  }

  /** Generates a realistic 7-day Addis Ababa traffic week across shared corridors & trains the ensemble. */
  replayTrainingWeek(days = 7): MlStatusResponse {
    this.seeded = true;
    const targetSegments = this.pickReplaySegments();
    const baseMidnightMs = Date.now() - days * 86_400_000;
    // 14 representative slots covering all 24h plus explicit 08:15 AM (33) and 14:00 PM (56)
    const slots = [2, 8, 16, 24, 29, 33, 36, 44, 56, 62, 68, 72, 77, 86];

    let obsSeq = this.observations.length;
    for (let dayOffset = 0; dayOffset < days; dayOffset++) {
      const dayBaseMs = baseMidnightMs + dayOffset * 86_400_000;
      const dayStart = new Date(dayBaseMs);
      dayStart.setHours(0, 0, 0, 0);
      const midnightMs = dayStart.getTime();
      const dayOfWeek = dayStart.getDay();
      const dayType = getDayType(dayOfWeek);
      const isWeekend = dayType === 'weekend';

      for (const slot of slots) {
        const arrivedAt = midnightMs + slot * 900_000;
        const morningPeak = slot >= 28 && slot <= 38;
        const eveningPeak = slot >= 66 && slot <= 78;
        const midday = slot >= 40 && slot <= 64;

        let baseMult = 0.85;
        let crowd: CrowdLevel = 'low';
        let baseDwell = 11;

        if (morningPeak) {
          baseMult = isWeekend ? 1.18 : 1.72;
          crowd = isWeekend ? 'medium' : 'high';
          baseDwell = isWeekend ? 16 : 26;
        } else if (eveningPeak) {
          baseMult = isWeekend ? 1.24 : 1.85;
          crowd = isWeekend ? 'medium' : 'high';
          baseDwell = isWeekend ? 18 : 29;
        } else if (midday) {
          baseMult = isWeekend ? 0.96 : 1.06;
          crowd = 'medium';
          baseDwell = 16;
        }

        for (const seg of targetSegments) {
          obsSeq++;
          const jitter = 0.94 + seededNoise(obsSeq) * 0.12;
          const elevDraw =
            seg.elevationGainM > 0
              ? 1 + (seg.elevationGainM / 100) * 0.14
              : Math.max(0.92, 1 + (seg.elevationGainM / 100) * 0.05);
          const baselineSec = Math.max(10, seg.distanceMeters / BASELINE_FREE_SPEED_MPS);
          const travelTimeSec = Number((baselineSec * baseMult * elevDraw * jitter).toFixed(1));
          const dwellTimeSec = Number((baseDwell * (0.9 + seededNoise(obsSeq + 7) * 0.2)).toFixed(1));
          const routeRef = seg.sharedByRoutes[0]?.routeCode ?? 'AB056';

          const obs: SegmentObservation = {
            id: randomUUID(),
            segmentId: seg.segmentId,
            routeCode: routeRef,
            operator: routeRef.startsWith('SH') ? 'Sheger' : routeRef.startsWith('V') ? 'Green Addis' : 'Anbessa',
            busId: `sim-replay-${routeRef}`,
            departedAt: arrivedAt - Math.round(travelTimeSec * 1000),
            arrivedAt,
            travelTimeSec,
            dwellTimeSec,
            timeSlot15Min: slot,
            dayOfWeek,
            crowdLevel: crowd,
            upstreamRatio: Number((travelTimeSec / baselineSec).toFixed(3)),
          };

          this.pushObservation(obs);
          this.updateProfileEwma(
            seg.segmentId,
            dayType,
            slot,
            travelTimeSec,
            dwellTimeSec,
            arrivedAt,
            true,
          );
          this.recordRollingRatio(seg.segmentId, arrivedAt, obs.upstreamRatio);
        }
      }
    }

    this.trainModel();
    return this.getStatus();
  }

  /** Trains 10-tree depth-4 bagged CART ensembles using chronological 80/20 validation split. */
  trainModel(): ModelTrainingRun {
    if (this.observations.length < 20) {
      throw new Error('Insufficient observations to train ML ETA ensemble (need >= 20)');
    }

    const sorted = [...this.observations].sort((a, b) => a.arrivedAt - b.arrivedAt);
    const splitIdx = Math.floor(sorted.length * 0.8);
    const trainObs = sorted.slice(0, splitIdx);
    const valObs = sorted.slice(splitIdx);

    const trainTravelSamples: TrainingSample[] = [];
    const trainDwellSamples: TrainingSample[] = [];
    for (const obs of trainObs) {
      const seg = this.graph.getSegment(obs.segmentId);
      if (!seg) continue;
      const baselineSec = Math.max(10, seg.distanceMeters / BASELINE_FREE_SPEED_MPS);
      const features = this.buildTravelFeatures(
        seg,
        obs.timeSlot15Min,
        obs.dayOfWeek,
        obs.crowdLevel,
        obs.upstreamRatio,
      );
      trainTravelSamples.push({
        features,
        target: Math.max(0.5, Math.min(3.5, obs.travelTimeSec / baselineSec)),
      });
      trainDwellSamples.push({
        features: this.buildDwellFeatures(obs.timeSlot15Min, obs.dayOfWeek, obs.crowdLevel),
        target: Math.max(4, Math.min(90, obs.dwellTimeSec)),
      });
    }

    const candidateTravelTrees = fitBaggedEnsemble(trainTravelSamples, {
      treeCount: 10,
      maxDepth: 4,
      minLeafSamples: 8,
      seed: 42 + this.modelVersionSeq,
    });
    const candidateDwellTrees = fitBaggedEnsemble(trainDwellSamples, {
      treeCount: 10,
      maxDepth: 4,
      minLeafSamples: 8,
      seed: 142 + this.modelVersionSeq,
    });

    // Chronological validation on trailing 20%
    let absErrSum = 0;
    let sqErrSum = 0;
    let apeSum = 0;
    let valCount = 0;

    for (const obs of valObs) {
      const seg = this.graph.getSegment(obs.segmentId);
      if (!seg) continue;
      const baselineSec = Math.max(10, seg.distanceMeters / BASELINE_FREE_SPEED_MPS);
      const features = this.buildTravelFeatures(
        seg,
        obs.timeSlot15Min,
        obs.dayOfWeek,
        obs.crowdLevel,
        obs.upstreamRatio,
      );
      const predMult = predictBaggedEnsemble(candidateTravelTrees, features);
      const predSec = baselineSec * predMult;
      const err = Math.abs(predSec - obs.travelTimeSec);
      absErrSum += err;
      sqErrSum += err * err;
      apeSum += err / Math.max(5, obs.travelTimeSec);
      valCount++;
    }

    const maeSec = valCount > 0 ? Number((absErrSum / valCount).toFixed(2)) : 0;
    const rmseSec = valCount > 0 ? Number(Math.sqrt(sqErrSum / valCount).toFixed(2)) : 0;
    const mapePct = valCount > 0 ? Number(((apeSum / valCount) * 100).toFixed(2)) : 0;

    const baselineMaeSec = this.activeModel?.validation.maeSec;
    const promoted = baselineMaeSec === undefined || maeSec <= baselineMaeSec;
    this.modelVersionSeq += 1;
    const trainedAt = new Date().toISOString();

    if (promoted) {
      this.travelTrees = candidateTravelTrees;
      this.dwellTrees = candidateDwellTrees;
      this.activeModel = {
        version: this.modelVersionSeq,
        algorithm: 'BaggedCARTEnsemble(10 trees, depth=4)',
        treeCount: 10,
        maxDepth: 4,
        trainedAt,
        featureNames: [...FEATURE_NAMES],
        validation: { maeSec, rmseSec, mapePct },
        trainSamples: trainTravelSamples.length,
        validationSamples: valCount,
      };
    }

    const run: ModelTrainingRun = {
      version: this.modelVersionSeq,
      trainedAt,
      trainSamples: trainTravelSamples.length,
      validationSamples: valCount,
      maeSec,
      rmseSec,
      mapePct,
      promoted,
    };
    this.modelHistory.unshift(run);
    if (this.modelHistory.length > 25) this.modelHistory.pop();

    this.logger.log(
      `ML ETA v${run.version}: train=${run.trainSamples} val=${run.validationSamples} MAE=${maeSec}s RMSE=${rmseSec}s MAPE=${mapePct}% promoted=${promoted}`,
    );
    return run;
  }

  predictSegmentDuration(
    segmentId: string,
    slot15Min: number,
    dayOfWeek: number,
    crowdLevel: CrowdLevel = 'medium',
  ): { travelTimeSec: number; dwellTimeSec: number; modelUsed: EtaModelKind } {
    const seg = this.graph.getSegment(segmentId);
    if (!seg) {
      return { travelTimeSec: 60, dwellTimeSec: 20, modelUsed: 'kinematic' };
    }

    const dayType = getDayType(dayOfWeek);
    const profile = this.profiles.get(`${segmentId}:${dayType}:${slot15Min}`);

    if (this.travelTrees.length > 0) {
      const ratio = this.getRolling30MinRatio(segmentId);
      const features = this.buildTravelFeatures(seg, slot15Min, dayOfWeek, crowdLevel, ratio);
      const mult = Math.max(0.65, Math.min(2.8, predictBaggedEnsemble(this.travelTrees, features)));
      const baselineSec = Math.max(10, seg.distanceMeters / BASELINE_FREE_SPEED_MPS);
      const travelTimeSec = Math.max(5, Math.round(baselineSec * mult));

      const dwellFeatures = this.buildDwellFeatures(slot15Min, dayOfWeek, crowdLevel);
      const dwellTimeSec =
        this.dwellTrees.length > 0
          ? Math.max(4, Math.min(90, Math.round(predictBaggedEnsemble(this.dwellTrees, dwellFeatures))))
          : Math.round(profile?.ewmaDwellSec ?? 18);

      return { travelTimeSec, dwellTimeSec, modelUsed: 'ml' };
    }

    if (profile) {
      return {
        travelTimeSec: Math.max(5, Math.round(profile.ewmaTravelSec)),
        dwellTimeSec: Math.max(4, Math.round(profile.ewmaDwellSec)),
        modelUsed: 'ewma',
      };
    }

    return {
      travelTimeSec: Math.max(5, Math.round(seg.distanceMeters / 4.8)),
      dwellTimeSec: 20,
      modelUsed: 'kinematic',
    };
  }

  predictRouteEta(query: PredictEtaQueryDto): PredictRouteEtaResponse {
    const route = this.routes.findByCode(query.routeCode);
    if (!route) {
      throw new NotFoundException(`Route '${query.routeCode}' not found`);
    }

    const dirStops = [...route.directions[query.direction].stops].sort((a, b) => a.order - b.order);
    let startIdx = 0;
    if (query.fromStopId) {
      const idx = dirStops.findIndex((s) => s.id === query.fromStopId);
      if (idx === -1) {
        throw new NotFoundException(`Stop '${query.fromStopId}' not found on route ${route.code}`);
      }
      startIdx = idx;
    }

    const nowDate = new Date();
    const dayOfWeek = nowDate.getDay();
    const startSlot = query.departureSlot ?? getSlot15Min(nowDate.getTime());
    const crowd: CrowdLevel = query.crowdLevel ?? (isPeakSlot(startSlot) ? 'high' : 'medium');

    const predictions: RouteEtaStopPrediction[] = [];
    let elapsedSec = 0;

    for (let i = startIdx; i < dirStops.length; i++) {
      const stop = dirStops[i];
      if (i === startIdx) {
        predictions.push({
          stopId: stop.id,
          stopName: stop.name,
          order: stop.order,
          cumulativeEtaSeconds: 0,
          cumulativeEtaMinutes: 0,
          segmentTravelSec: 0,
          dwellSec: 0,
          timeSlot15Min: startSlot,
          modelUsed: this.activeModel ? 'ml' : 'kinematic',
        });
        continue;
      }

      const prevStop = dirStops[i - 1];
      const segId = makeSegmentId(prevStop.id, stop.id);
      const currentSlot = (startSlot + Math.floor(elapsedSec / 900)) % 96;
      const pred = this.predictSegmentDuration(segId, currentSlot, dayOfWeek, crowd);
      const isFinalStop = i === dirStops.length - 1;
      const dwell = isFinalStop ? 0 : pred.dwellTimeSec;

      elapsedSec += pred.travelTimeSec + dwell;

      predictions.push({
        stopId: stop.id,
        stopName: stop.name,
        order: stop.order,
        cumulativeEtaSeconds: Math.round(elapsedSec),
        cumulativeEtaMinutes: Math.round(elapsedSec / 60),
        segmentTravelSec: pred.travelTimeSec,
        dwellSec: dwell,
        timeSlot15Min: currentSlot,
        modelUsed: pred.modelUsed,
      });
    }

    return {
      routeCode: route.code,
      routeName: route.name,
      direction: query.direction,
      departureSlot: startSlot,
      dayType: getDayType(dayOfWeek),
      crowdLevel: crowd,
      totalEtaSeconds: Math.round(elapsedSec),
      totalEtaMinutes: Math.round(elapsedSec / 60),
      stops: predictions,
    };
  }

  async predictRouteEtaLive(query: PredictEtaQueryDto): Promise<PredictRouteEtaResponse> {
    const base = this.predictRouteEta(query);
    if (!this.sidecar) return base;

    const route = this.routes.findByCode(query.routeCode);
    if (!route) return base;
    const dirStops = [...route.directions[query.direction].stops].sort((a, b) => a.order - b.order);
    const startIdx = query.fromStopId ? dirStops.findIndex((s) => s.id === query.fromStopId) : 0;
    if (startIdx < 0 || dirStops.length - startIdx < 2) return base;

    const links = [];
    for (let i = startIdx; i < dirStops.length - 1; i++) {
      const from = dirStops[i];
      const to = dirStops[i + 1];
      links.push({
        segmentId: makeSegmentId(from.id, to.id),
        from: { id: from.id, lat: from.lat, lng: from.lng },
        to: { id: to.id, lat: to.lat, lng: to.lng },
      });
    }

    const nowDate = new Date();
    const startSlot = query.departureSlot ?? base.departureSlot;
    const departureDt = new Date(nowDate);
    departureDt.setHours(Math.floor((startSlot * 15) / 60), (startSlot * 15) % 60, 0, 0);

    const sidecarRes = await this.sidecar.predictRouteEta({
      links,
      currentSegmentProgress: 0,
      departureIso: departureDt.toISOString(),
      crowdLevel: query.crowdLevel ?? base.crowdLevel,
    });
    if (!sidecarRes || sidecarRes.matchedByLinkIndex.size === 0) {
      return base;
    }

    const updatedStops: RouteEtaStopPrediction[] = [base.stops[0]];
    let elapsedSec = 0;
    for (let idx = 0; idx < links.length; idx++) {
      const baseStop = base.stops[idx + 1];
      const matched = sidecarRes.matchedByLinkIndex.get(idx);
      const useSidecar = Boolean(
        matched && MODEL_RANK[matched.etaModel] >= MODEL_RANK[baseStop.modelUsed],
      );
      const segTravel = useSidecar ? Math.round(matched!.segmentTravelSec) : baseStop.segmentTravelSec;
      const isFinalStop = idx === links.length - 1;
      const dwell = isFinalStop
        ? 0
        : useSidecar
          ? Math.round(matched!.predictedDwellSec)
          : baseStop.dwellSec;
      elapsedSec += segTravel + dwell;

      updatedStops.push({
        ...baseStop,
        cumulativeEtaSeconds: Math.round(elapsedSec),
        cumulativeEtaMinutes: Math.round(elapsedSec / 60),
        segmentTravelSec: segTravel,
        dwellSec: dwell,
        timeSlot15Min: useSidecar ? matched!.timeSlot15Min : baseStop.timeSlot15Min,
        modelUsed: useSidecar ? matched!.etaModel : baseStop.modelUsed,
      });
    }

    const totalSec = Math.round(elapsedSec);
    return {
      ...base,
      totalEtaSeconds: totalSec,
      totalEtaMinutes: Math.round(totalSec / 60),
      stops: updatedStops,
    };
  }

  /** Time-advancing bus-to-stop ETA used by TrackingService.findNearestBuses(). */
  predictBusToStopEta(input: {
    stops: Array<Stop & { offsetM: number }>;
    busProgressM: number;
    targetStopId: string;
    timestampMs?: number;
    fallbackSpeedMps: number;
  }): { etaSeconds: number; etaMinutes: number; etaModel: EtaModelKind } {
    const slice = this.resolveBusStopSlice(input.stops, input.busProgressM, input.targetStopId);
    if (!slice) {
      return { etaSeconds: 0, etaMinutes: 0, etaModel: this.activeModel ? 'ml' : 'kinematic' };
    }

    const nowMs = input.timestampMs ?? Date.now();
    const dayOfWeek = new Date(nowMs).getDay();
    const startSlot = getSlot15Min(nowMs);
    const crowd: CrowdLevel = isPeakSlot(startSlot) ? 'high' : 'medium';

    let elapsedSec = 0;
    let modelUsed: EtaModelKind = this.activeModel ? 'ml' : 'kinematic';

    for (let i = slice.segStartIdx; i < slice.targetIdx; i++) {
      const from = input.stops[i];
      const to = input.stops[i + 1];
      const segId = makeSegmentId(from.id, to.id);
      const currentSlot = (startSlot + Math.floor(elapsedSec / 900)) % 96;
      const pred = this.predictSegmentDuration(segId, currentSlot, dayOfWeek, crowd);
      modelUsed = pred.modelUsed;

      if (i === slice.segStartIdx) {
        elapsedSec += pred.travelTimeSec * slice.firstSegmentRemainingFrac;
      } else {
        elapsedSec += pred.travelTimeSec;
      }

      if (i + 1 < slice.targetIdx) {
        elapsedSec += pred.dwellTimeSec;
      }
    }

    const etaSeconds = Math.max(0, Math.round(elapsedSec));
    return {
      etaSeconds,
      etaMinutes: Math.round(etaSeconds / 60),
      etaModel: modelUsed,
    };
  }

  /** Queries FastAPI `:8001/api/ml/predict-route-eta` when online, with fast in-process fallback. */
  async predictBusToStopEtaLive(input: {
    stops: Array<Stop & { offsetM: number }>;
    busProgressM: number;
    targetStopId: string;
    timestampMs?: number;
    fallbackSpeedMps: number;
  }): Promise<{ etaSeconds: number; etaMinutes: number; etaModel: EtaModelKind }> {
    const fallback = this.predictBusToStopEta(input);
    if (!this.sidecar) return fallback;

    const slice = this.resolveBusStopSlice(input.stops, input.busProgressM, input.targetStopId);
    if (!slice) return fallback;

    const links = [];
    for (let i = slice.segStartIdx; i < slice.targetIdx; i++) {
      const from = input.stops[i];
      const to = input.stops[i + 1];
      links.push({
        segmentId: makeSegmentId(from.id, to.id),
        from: { id: from.id, lat: from.lat, lng: from.lng },
        to: { id: to.id, lat: to.lat, lng: to.lng },
      });
    }

    const nowMs = input.timestampMs ?? Date.now();
    const startSlot = getSlot15Min(nowMs);
    const crowd: CrowdLevel = isPeakSlot(startSlot) ? 'high' : 'medium';

    const sidecarRes = await this.sidecar.predictRouteEta({
      links,
      currentSegmentProgress: 1 - slice.firstSegmentRemainingFrac,
      departureIso: new Date(nowMs).toISOString(),
      crowdLevel: crowd,
    });
    if (!sidecarRes || sidecarRes.matchedByLinkIndex.size === 0) {
      return fallback;
    }

    const dayOfWeek = new Date(nowMs).getDay();
    let elapsedSec = 0;
    let modelUsed: EtaModelKind = fallback.etaModel;

    for (let i = slice.segStartIdx; i < slice.targetIdx; i++) {
      const linkIdx = i - slice.segStartIdx;
      const matched = sidecarRes.matchedByLinkIndex.get(linkIdx);
      const from = input.stops[i];
      const to = input.stops[i + 1];
      const segId = makeSegmentId(from.id, to.id);
      const currentSlot = (startSlot + Math.floor(elapsedSec / 900)) % 96;
      const pred = this.predictSegmentDuration(segId, currentSlot, dayOfWeek, crowd);
      const useSidecar = Boolean(
        matched && MODEL_RANK[matched.etaModel] >= MODEL_RANK[pred.modelUsed],
      );

      let segTravel: number;
      let segDwell: number;
      if (useSidecar) {
        segTravel = matched!.segmentTravelSec;
        segDwell = matched!.predictedDwellSec;
        modelUsed = matched!.etaModel;
      } else {
        segTravel = pred.travelTimeSec;
        segDwell = pred.dwellTimeSec;
        modelUsed = pred.modelUsed;
      }

      elapsedSec +=
        i === slice.segStartIdx && !useSidecar
          ? segTravel * slice.firstSegmentRemainingFrac
          : segTravel;

      if (i + 1 < slice.targetIdx) {
        elapsedSec += segDwell;
      }
    }

    const etaSeconds = Math.max(0, Math.round(elapsedSec));
    return {
      etaSeconds,
      etaMinutes: Math.round(etaSeconds / 60),
      etaModel: modelUsed,
    };
  }

  private resolveBusStopSlice(
    stops: Array<Stop & { offsetM: number }>,
    busProgressM: number,
    targetStopId: string,
  ): { segStartIdx: number; targetIdx: number; firstSegmentRemainingFrac: number } | null {
    const targetIdx = stops.findIndex((s) => s.id === targetStopId);
    if (targetIdx <= 0 || busProgressM >= stops[targetIdx].offsetM) {
      return null;
    }

    let segStartIdx = 0;
    for (let i = 0; i < targetIdx; i++) {
      if (stops[i + 1].offsetM > busProgressM) {
        segStartIdx = i;
        break;
      }
    }

    const from = stops[segStartIdx];
    const to = stops[segStartIdx + 1];
    const segLen = Math.max(1, to.offsetM - from.offsetM);
    const firstSegmentRemainingFrac = Math.max(
      0,
      Math.min(1, (to.offsetM - busProgressM) / segLen),
    );
    return { segStartIdx, targetIdx, firstSegmentRemainingFrac };
  }

  getStatus(): MlStatusResponse {
    const shared = this.graph.getSharedSegments(2);
    const peakVsMiddaySample = this.computePeakVsMiddaySample(shared);
    return {
      model: this.activeModel,
      history: [...this.modelHistory],
      observationCount: this.observations.length,
      sharedSegmentsCount: shared.length,
      peakVsMiddaySample,
    };
  }

  getSegmentHeatmap(rawSegmentId: string): SegmentHeatmapResponse {
    const segmentId = decodeURIComponent(rawSegmentId);
    const segment = this.graph.getSegment(segmentId);
    if (!segment) {
      throw new NotFoundException(`Segment '${segmentId}' not found`);
    }

    const baselineSec = Math.max(10, segment.distanceMeters / BASELINE_FREE_SPEED_MPS);
    const slots24h: HeatmapSlot24h[] = [];

    for (let hour = 0; hour < 24; hour++) {
      const slot = hour === 8 ? 33 : hour * 4;
      const label = `${String(hour).padStart(2, '0')}:00`;
      const crowd: CrowdLevel = isPeakSlot(slot) ? 'high' : hour >= 10 && hour <= 16 ? 'medium' : 'low';
      const pred = this.predictSegmentDuration(segmentId, slot, 2 /* Tuesday */, crowd);

      // Aggregate any observed EWMA profiles within this hour (slots hour*4 .. hour*4+3)
      let ewmaSum = 0;
      let ewmaCount = 0;
      let totalSamples = 0;
      for (let sub = 0; sub < 4; sub++) {
        const prof = this.profiles.get(`${segmentId}:weekday:${hour * 4 + sub}`);
        if (prof) {
          ewmaSum += prof.ewmaTravelSec;
          ewmaCount++;
          totalSamples += prof.sampleCount;
        }
      }
      const ewmaTravelSec = ewmaCount > 0 ? Math.round(ewmaSum / ewmaCount) : pred.travelTimeSec;
      const ratio = pred.travelTimeSec / baselineSec;
      const congestionLevel: CongestionLevel =
        ratio >= 1.65 ? 'severe' : ratio >= 1.3 ? 'heavy' : ratio >= 1.05 ? 'moderate' : 'free';

      slots24h.push({
        hour,
        label,
        ewmaTravelSec,
        mlPredictedSec: pred.travelTimeSec,
        sampleCount: totalSamples,
        congestionLevel,
      });
    }

    return { segment, slots24h };
  }

  private computePeakVsMiddaySample(shared: CorridorSegment[]): PeakVsMiddaySample | null {
    const candidate =
      shared.find(
        (s) =>
          s.distanceMeters >= 300 &&
          this.profiles.has(`${s.segmentId}:weekday:33`) &&
          s.sharedByRoutes.some((r) => r.routeCode === 'AB056' || r.routeCode === 'V-01'),
      ) ??
      shared.find((s) => this.profiles.has(`${s.segmentId}:weekday:33`)) ??
      shared[0];

    if (!candidate) return null;

    const peak0815 = this.predictSegmentDuration(candidate.segmentId, 33, 2, 'high');
    const midday1400 = this.predictSegmentDuration(candidate.segmentId, 56, 2, 'medium');
    const peakSlowdownPct =
      midday1400.travelTimeSec > 0
        ? Math.round(
            ((peak0815.travelTimeSec - midday1400.travelTimeSec) / midday1400.travelTimeSec) * 100,
          )
        : 0;

    return {
      segmentId: candidate.segmentId,
      segmentLabel: `${candidate.fromName} → ${candidate.toName}`,
      distanceMeters: candidate.distanceMeters,
      peak0815Sec: peak0815.travelTimeSec,
      midday1400Sec: midday1400.travelTimeSec,
      peakSlowdownPct,
    };
  }

  private pickReplaySegments(): CorridorSegment[] {
    const priorityRoutes = new Set(['AB056', 'AB001', 'AB031', 'AB053', 'V-01', 'V-02']);
    const picked = new Map<string, CorridorSegment>();

    // Prefer shared multi-route segments on the priority corridors first
    for (const seg of this.graph.getSharedSegments(2)) {
      if (seg.sharedByRoutes.some((ref) => priorityRoutes.has(ref.routeCode))) {
        picked.set(seg.segmentId, seg);
      }
      if (picked.size >= 30) break;
    }

    for (const seg of this.graph.getAllSegments()) {
      if (seg.sharedByRoutes.some((ref) => priorityRoutes.has(ref.routeCode))) {
        picked.set(seg.segmentId, seg);
      }
      if (picked.size >= 40) break;
    }

    for (const seg of this.graph.getStats().topSharedSegments) {
      picked.set(seg.segmentId, seg);
      if (picked.size >= 48) break;
    }

    return [...picked.values()];
  }

  private pushObservation(obs: SegmentObservation): void {
    this.observations.push(obs);
    this.observationById.set(obs.id, obs);
    if (this.observations.length > MAX_OBSERVATIONS) {
      const removed = this.observations.shift();
      if (removed) this.observationById.delete(removed.id);
    }
  }

  private updateProfileEwma(
    segmentId: string,
    dayType: DayType,
    timeSlot15Min: number,
    travelTimeSec: number,
    dwellTimeSec: number,
    timestampMs: number,
    incrementCount: boolean,
  ): void {
    const key = `${segmentId}:${dayType}:${timeSlot15Min}`;
    const existing = this.profiles.get(key);
    const updatedAt = new Date(timestampMs).toISOString();

    if (!existing) {
      this.profiles.set(key, {
        segmentId,
        dayType,
        timeSlot15Min,
        ewmaTravelSec: travelTimeSec,
        ewmaDwellSec: dwellTimeSec,
        sampleCount: 1,
        updatedAt,
      });
      return;
    }

    existing.ewmaTravelSec = Number(
      (EWMA_ALPHA * travelTimeSec + (1 - EWMA_ALPHA) * existing.ewmaTravelSec).toFixed(2),
    );
    existing.ewmaDwellSec = Number(
      (EWMA_ALPHA * dwellTimeSec + (1 - EWMA_ALPHA) * existing.ewmaDwellSec).toFixed(2),
    );
    if (incrementCount) existing.sampleCount += 1;
    existing.updatedAt = updatedAt;
  }

  private recordRollingRatio(segmentId: string, atMs: number, ratio: number): void {
    const cutoff = atMs - 1_800_000;
    const list = (this.rollingSegmentObs.get(segmentId) ?? []).filter((e) => e.atMs >= cutoff);
    list.push({ atMs, ratio });
    if (list.length > 30) list.shift();
    this.rollingSegmentObs.set(segmentId, list);
  }

  private getRolling30MinRatio(segmentId: string): number {
    const list = this.rollingSegmentObs.get(segmentId);
    if (!list || list.length === 0) return 1.0;
    return list.reduce((sum, item) => sum + item.ratio, 0) / list.length;
  }

  private buildTravelFeatures(
    segment: CorridorSegment,
    slot15Min: number,
    dayOfWeek: number,
    crowdLevel: CrowdLevel,
    rollingRatio: number,
  ): number[] {
    const angle = (2 * Math.PI * slot15Min) / 96;
    const dayType = getDayType(dayOfWeek);
    const profile = this.profiles.get(`${segment.segmentId}:${dayType}:${slot15Min}`);
    const baselineSec = Math.max(10, segment.distanceMeters / BASELINE_FREE_SPEED_MPS);
    const slotEwmaSec = profile?.ewmaTravelSec ?? baselineSec;

    return [
      segment.distanceMeters,
      Math.sin(angle),
      Math.cos(angle),
      isPeakSlot(slot15Min) ? 1 : 0,
      dayType === 'weekend' ? 1 : 0,
      crowdToNum(crowdLevel),
      slotEwmaSec,
      rollingRatio,
      segment.elevationGainM,
    ];
  }

  private buildDwellFeatures(
    slot15Min: number,
    dayOfWeek: number,
    crowdLevel: CrowdLevel,
  ): number[] {
    const angle = (2 * Math.PI * slot15Min) / 96;
    const isWeekend = getDayType(dayOfWeek) === 'weekend' ? 1 : 0;
    return [
      isPeakSlot(slot15Min) ? 1 : 0,
      isWeekend,
      crowdToNum(crowdLevel),
      Math.sin(angle),
      Math.cos(angle),
    ];
  }
}
