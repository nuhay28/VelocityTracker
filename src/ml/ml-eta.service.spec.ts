import { GraphService, makeSegmentId } from '../graph/graph.service.js';
import { RoutesService } from '../routes/routes.service.js';
import { buildDirectionalPath } from '../tracking/path.util.js';
import { MlEtaService } from './ml-eta.service.js';
import { MlSidecarClient } from './ml-sidecar.bridge.js';

describe('MlEtaService (Geofence Recorder & Bagged CART ETA Engine)', () => {
  let routes: RoutesService;
  let graph: GraphService;
  let ml: MlEtaService;

  beforeEach(() => {
    routes = new RoutesService();
    graph = new GraphService(routes);
    graph.onModuleInit();
    ml = new MlEtaService(routes, graph);
    ml.onModuleInit();
  });

  it('trains 10-tree depth-4 ensemble on 7-day replay with chronological MAE and peak > midday ETA', () => {
    const status = ml.getStatus();
    expect(status.model).not.toBeNull();
    expect(status.model?.treeCount).toBe(10);
    expect(status.model?.maxDepth).toBe(4);
    expect(status.model?.validation.maeSec).toBeGreaterThanOrEqual(0);
    expect(status.model?.validation.maeSec).toBeLessThan(35);
    expect(status.observationCount).toBeGreaterThan(2000);
    expect(status.history).toHaveLength(1);
    expect(status.history[0].promoted).toBe(true);

    expect(status.peakVsMiddaySample).not.toBeNull();
    const sample = status.peakVsMiddaySample!;
    expect(sample.peak0815Sec).toBeGreaterThan(sample.midday1400Sec);
    expect(sample.peakSlowdownPct).toBeGreaterThan(20);
  });

  it('predicts higher 08:15 AM peak duration than 14:00 PM midday duration on shared corridor segments', () => {
    const segId = makeSegmentId('stop_4_kilo_1', 'stop_arat_kilo_4');
    const peakPred = ml.predictSegmentDuration(segId, 33, 2, 'high'); // 08:15 AM weekday
    const middayPred = ml.predictSegmentDuration(segId, 56, 2, 'medium'); // 14:00 PM weekday

    expect(peakPred.modelUsed).toBe('ml');
    expect(middayPred.modelUsed).toBe('ml');
    expect(peakPred.travelTimeSec).toBeGreaterThan(middayPred.travelTimeSec);
    expect(peakPred.dwellTimeSec).toBeGreaterThan(middayPred.dwellTimeSec);
  });

  it('computes time-advancing stop-by-stop route ETAs and 24h segment heatmap', () => {
    const routeEta = ml.predictRouteEta({
      routeCode: '56',
      direction: 'outbound',
      departureSlot: 33,
      crowdLevel: 'high',
    });
    expect(routeEta.routeCode).toBe('AB056');
    expect(routeEta.stops.length).toBeGreaterThan(10);
    expect(routeEta.totalEtaSeconds).toBeGreaterThan(600);
    for (let i = 1; i < routeEta.stops.length; i++) {
      expect(routeEta.stops[i].cumulativeEtaSeconds).toBeGreaterThan(
        routeEta.stops[i - 1].cumulativeEtaSeconds,
      );
    }

    const sampleSegId = ml.getStatus().peakVsMiddaySample!.segmentId;
    const heatmap = ml.getSegmentHeatmap(sampleSegId);
    expect(heatmap.slots24h).toHaveLength(24);
    expect(heatmap.slots24h[8].mlPredictedSec).toBeGreaterThan(
      heatmap.slots24h[14].mlPredictedSec,
    );
  });

  it('records real stop-to-stop geofence arrivals, dwell times, and filters teleport anomalies', () => {
    const route = routes.findOne('V-01');
    const path = buildDirectionalPath(route, 'outbound');
    const stop0 = path.stops[0];
    const stop1 = path.stops[1];
    const stop2 = path.stops[2];
    const beforeCount = ml.getStatus().observationCount;
    const t0 = Date.now();

    // Enter stop0
    ml.recordTelemetryUpdate({
      busId: 'bus-geofence-1',
      routeCode: route.code,
      operator: route.operator,
      direction: 'outbound',
      lat: stop0.lat,
      lng: stop0.lng,
      speedMps: 0.5,
      progressM: stop0.offsetM,
      timestampMs: t0,
      pathStops: path.stops,
    });

    // Exit stop0 after 18s dwell (> 30m away, > 1.4 m/s)
    ml.recordTelemetryUpdate({
      busId: 'bus-geofence-1',
      routeCode: route.code,
      operator: route.operator,
      direction: 'outbound',
      lat: stop0.lat + 0.0006,
      lng: stop0.lng + 0.0006,
      speedMps: 4.5,
      progressM: stop0.offsetM + 80,
      timestampMs: t0 + 18_000,
      pathStops: path.stops,
    });

    // Anomaly: arrive at stop1 in only 2s -> filtered out!
    const badObs = ml.recordTelemetryUpdate({
      busId: 'bus-geofence-1',
      routeCode: route.code,
      operator: route.operator,
      direction: 'outbound',
      lat: stop1.lat,
      lng: stop1.lng,
      speedMps: 6,
      progressM: stop1.offsetM,
      timestampMs: t0 + 20_000,
      pathStops: path.stops,
    });
    expect(badObs).toBeNull();

    // Exit stop1 after 15s dwell
    ml.recordTelemetryUpdate({
      busId: 'bus-geofence-1',
      routeCode: route.code,
      operator: route.operator,
      direction: 'outbound',
      lat: stop1.lat + 0.0006,
      lng: stop1.lng + 0.0006,
      speedMps: 5.0,
      progressM: stop1.offsetM + 80,
      timestampMs: t0 + 35_000,
      pathStops: path.stops,
    });

    // Valid arrival at stop2 320s later
    const validObs = ml.recordTelemetryUpdate({
      busId: 'bus-geofence-1',
      routeCode: route.code,
      operator: route.operator,
      direction: 'outbound',
      lat: stop2.lat,
      lng: stop2.lng,
      speedMps: 1.0,
      progressM: stop2.offsetM,
      timestampMs: t0 + 355_000,
      pathStops: path.stops,
    });

    expect(validObs).not.toBeNull();
    expect(validObs?.segmentId).toBe(makeSegmentId(stop1.id, stop2.id));
    expect(validObs?.travelTimeSec).toBe(320);
    expect(ml.getStatus().observationCount).toBe(beforeCount + 1);

    // Exit stop2 after 22s dwell -> updates dwellTimeSec on observation
    ml.recordTelemetryUpdate({
      busId: 'bus-geofence-1',
      routeCode: route.code,
      operator: route.operator,
      direction: 'outbound',
      lat: stop2.lat + 0.0006,
      lng: stop2.lng + 0.0006,
      speedMps: 4.0,
      progressM: stop2.offsetM + 80,
      timestampMs: t0 + 377_000,
      pathStops: path.stops,
    });
    expect(validObs?.dwellTimeSec).toBe(22);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('supports retrain and replay-week while enforcing the MAE promotion gate', () => {
    const baselineMae = ml.getStatus().model!.validation.maeSec;
    const run = ml.trainModel();
    expect(run.version).toBe(2);
    expect(ml.getStatus().history).toHaveLength(2);

    const replayed = ml.replayTrainingWeek(2);
    expect(replayed.history).toHaveLength(3);
    expect(replayed.history[0].version).toBe(3);
    // Promotion gate keeps the best MAE model active
    expect(replayed.model?.validation.maeSec).toBeLessThanOrEqual(baselineMae);
  });

  it('bridges stop arrivals and route ETAs to the FastAPI :8001 sidecar with offline fallback', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        total_eta_sec: 142.5,
        stops: [
          {
            segment_id: 'SEG_00238_00237',
            to_stop_id: 'ADD_STOP_00237',
            to_stop_name: 'Meskel Square',
            segment_travel_sec: 120.5,
            predicted_dwell_sec: 22.0,
            eta_sec_from_now: 120.5,
            eta_iso: '2026-12-14T08:17:00+03:00',
            time_slot_15min: 33,
            prediction_source: 'ml_hgbr',
          },
        ],
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const client = new MlSidecarClient({ baseUrl: 'http://localhost:8001', enabled: true });
    const recorded = await client.recordObservation({
      segmentId: 'SEG_00238_00237',
      busNumber: 'AB056',
      departedAtIso: '2026-12-14T08:15:00+03:00',
      arrivedAtIso: '2026-12-14T08:17:00+03:00',
      travelTimeSec: 120,
      dwellTimeSec: 18,
      crowdLevel: 'high',
      upstreamRatio: 1.4,
    });
    expect(recorded).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:8001/api/ml/record-observation',
      expect.objectContaining({ method: 'POST' }),
    );

    const routeEta = await client.predictRouteEta({
      links: [
        {
          segmentId: 'SEG_00238_00237',
          from: { id: 'a', lat: 9.0, lng: 38.7 },
          to: { id: 'b', lat: 9.01, lng: 38.71 },
        },
      ],
      crowdLevel: 'high',
    });
    expect(routeEta?.etaModel).toBe('ml');
    expect(routeEta?.predictionSource).toBe('ml_hgbr');
    expect(routeEta?.totalEtaSec).toBe(142.5);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:8001/api/ml/predict-route-eta',
      expect.objectContaining({ method: 'POST' }),
    );

    // Offline / timeout fallback returns null cleanly without throwing
    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const offline = await client.predictRouteEta({
      links: [
        {
          segmentId: 'SEG_00238_00237',
          from: { id: 'a', lat: 9.0, lng: 38.7 },
          to: { id: 'b', lat: 9.01, lng: 38.71 },
        },
      ],
    });
    expect(offline).toBeNull();
  });

  it('never allows sidecar distance_fallback (kinematic) to overwrite trained TS ml predictions', async () => {
    const route = routes.findByCode('AB056')!;
    const stops = route.directions.outbound.stops;
    const matchedByLinkIndex = new Map(
      stops.slice(0, -1).map((toStop, idx) => [
        idx,
        {
          segmentId: `SEG_FALLBACK_${idx}`,
          segmentTravelSec: 999,
          predictedDwellSec: 45,
          timeSlot15Min: 33,
          predictionSource: 'distance_fallback',
          etaModel: 'kinematic' as const,
        },
      ]),
    );

    const mockBridge = {
      predictRouteEta: vi.fn().mockResolvedValue({
        totalEtaSec: 9999,
        etaModel: 'kinematic',
        predictionSource: 'distance_fallback',
        matchedByLinkIndex,
        stops: [],
      }),
    };

    const mlWithFallbackSidecar = new MlEtaService(routes, graph, mockBridge as never);
    mlWithFallbackSidecar.onModuleInit();

    const tsBaseline = mlWithFallbackSidecar.predictRouteEta({
      routeCode: 'AB056',
      direction: 'outbound',
      departureSlot: 33,
      crowdLevel: 'high',
    });
    const liveRes = await mlWithFallbackSidecar.predictRouteEtaLive({
      routeCode: 'AB056',
      direction: 'outbound',
      departureSlot: 33,
      crowdLevel: 'high',
    });

    expect(liveRes.totalEtaMinutes).toBe(tsBaseline.totalEtaMinutes);
    expect(liveRes.stops.slice(1).every((s) => s.modelUsed !== 'kinematic')).toBe(true);
  });
});
