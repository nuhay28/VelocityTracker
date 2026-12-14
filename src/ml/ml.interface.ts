import type { BusDirection } from '../buses/bus.interface.js';
import type { CorridorSegment } from '../graph/graph.interface.js';

export type CrowdLevel = 'low' | 'medium' | 'high';
export type DayType = 'weekday' | 'weekend';
export type EtaModelKind = 'ml' | 'ewma' | 'kinematic';
export type CongestionLevel = 'free' | 'moderate' | 'heavy' | 'severe';

export interface SegmentObservation {
  id: string;
  segmentId: string;
  routeCode: string;
  operator: string;
  busId: string;
  departedAt: number;
  arrivedAt: number;
  travelTimeSec: number;
  dwellTimeSec: number;
  timeSlot15Min: number; // 0..95
  dayOfWeek: number; // 0..6 (Sun..Sat)
  crowdLevel: CrowdLevel;
  upstreamRatio: number;
}

export interface SegmentTimeProfile {
  segmentId: string;
  dayType: DayType;
  timeSlot15Min: number;
  ewmaTravelSec: number;
  ewmaDwellSec: number;
  sampleCount: number;
  updatedAt: string;
}

export interface MlModelMetrics {
  maeSec: number;
  rmseSec: number;
  mapePct: number;
}

export interface ModelTrainingRun {
  version: number;
  trainedAt: string;
  trainSamples: number;
  validationSamples: number;
  maeSec: number;
  rmseSec: number;
  mapePct: number;
  promoted: boolean;
}

export interface MlModelSummary {
  version: number;
  algorithm: string;
  treeCount: number;
  maxDepth: number;
  trainedAt: string;
  featureNames: string[];
  validation: MlModelMetrics;
  trainSamples: number;
  validationSamples: number;
}

export interface PeakVsMiddaySample {
  segmentId: string;
  segmentLabel: string;
  distanceMeters: number;
  peak0815Sec: number;
  midday1400Sec: number;
  peakSlowdownPct: number;
}

export interface MlStatusResponse {
  model: MlModelSummary | null;
  history: ModelTrainingRun[];
  observationCount: number;
  sharedSegmentsCount: number;
  peakVsMiddaySample: PeakVsMiddaySample | null;
}

export interface HeatmapSlot24h {
  hour: number;
  label: string;
  ewmaTravelSec: number;
  mlPredictedSec: number;
  sampleCount: number;
  congestionLevel: CongestionLevel;
}

export interface SegmentHeatmapResponse {
  segment: CorridorSegment;
  slots24h: HeatmapSlot24h[];
}

export interface RouteEtaStopPrediction {
  stopId: string;
  stopName: string;
  order: number;
  cumulativeEtaSeconds: number;
  cumulativeEtaMinutes: number;
  segmentTravelSec: number;
  dwellSec: number;
  timeSlot15Min: number;
  modelUsed: EtaModelKind;
}

export interface PredictRouteEtaResponse {
  routeCode: string;
  routeName: string;
  direction: BusDirection;
  departureSlot: number;
  dayType: DayType;
  crowdLevel: CrowdLevel;
  totalEtaSeconds: number;
  totalEtaMinutes: number;
  stops: RouteEtaStopPrediction[];
}
