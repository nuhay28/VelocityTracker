import { RoutesService } from '../routes/routes.service.js';
import { buildDirectionalPath, pointAt, simplifyPolyline } from './path.util.js';
import { classifyNextStop, computeEtaSeconds, headingDeltaDeg, snapToPath } from './snap.util.js';

describe('Geo Path & Snap Computation Engine', () => {
  const routes = new RoutesService();
  const route56 = routes.findOne('AB056');
  const outboundPath = buildDirectionalPath(route56, 'outbound');

  it('builds a road-following DirectionalPath with monotonic stop offsets', () => {
    expect(outboundPath.total).toBeGreaterThan(10_000);
    expect(outboundPath.stops.length).toBe(route56.directions.outbound.stops.length);
    for (let i = 1; i < outboundPath.stops.length; i++) {
      expect(outboundPath.stops[i].offsetM).toBeGreaterThanOrEqual(outboundPath.stops[i - 1].offsetM);
    }
  });

  it('simplifies dense polylines via Ramer-Douglas-Peucker while preserving endpoints', () => {
    const line = [
      { lat: 9.0, lng: 38.75 },
      { lat: 9.005, lng: 38.750001 },
      { lat: 9.01, lng: 38.75 },
    ];
    const simplified = simplifyPolyline(line, 8);
    expect(simplified).toHaveLength(2);
    expect(simplified[0]).toEqual(line[0]);
    expect(simplified[1]).toEqual(line[2]);
  });

  it('snaps coordinates onto road polyline with window optimization and heading disambiguation', () => {
    const midOffset = outboundPath.total * 0.4;
    const midPt = pointAt(outboundPath, midOffset);
    const snap = snapToPath(outboundPath, { lat: midPt.lat + 0.0001, lng: midPt.lng }, {
      expectedProgressM: midOffset,
    });
    expect(snap.offRouteMeters).toBeLessThan(20);
    expect(Math.abs(snap.progressM - midOffset)).toBeLessThan(40);

    // Opposite heading yields ~180 deg delta
    const alignedDelta = headingDeltaDeg(snap.segmentBearingDeg, snap.segmentBearingDeg);
    const oppositeDelta = headingDeltaDeg((snap.segmentBearingDeg + 180) % 360, snap.segmentBearingDeg);
    expect(alignedDelta).toBeCloseTo(0, 1);
    expect(oppositeDelta).toBeCloseTo(180, 1);
  });

  it('computes ETA with EMA speed and intermediate stop dwell penalty (20s/stop)', () => {
    const firstStop = outboundPath.stops[0];
    const fifthStop = outboundPath.stops[4];
    const dist = fifthStop.offsetM - firstStop.offsetM;
    const etaSec = computeEtaSeconds(outboundPath, firstStop.offsetM, fifthStop.offsetM, 5, 20);
    // Stops 1, 2, 3 are strictly intermediate -> +60s dwell
    const expectedBase = dist / 5 + 3 * 20;
    expect(Math.abs(etaSec - expectedBase)).toBeLessThanOrEqual(25);
  });

  it('classifies AT_STOP, APPROACHING, and EN_ROUTE geofence states', () => {
    const targetStop = outboundPath.stops[3];
    const atStop = classifyNextStop(
      outboundPath,
      targetStop.offsetM - 10,
      { lat: targetStop.lat, lng: targetStop.lng },
      5,
    );
    expect(atStop.geofenceStatus).toBe('AT_STOP');
    expect(atStop.nextStop?.etaSeconds).toBe(0);

    const approachingPos = pointAt(outboundPath, Math.max(0, targetStop.offsetM - 220));
    const approaching = classifyNextStop(
      outboundPath,
      Math.max(0, targetStop.offsetM - 220),
      approachingPos,
      5,
    );
    expect(approaching.geofenceStatus).toBe('APPROACHING');
    expect(approaching.nextStop?.id).toBe(targetStop.id);

    // Find an inter-stop gap > 1000m so a point 500m before the stop is guaranteed > 350m and > 90s away
    const gapIdx = outboundPath.stops.findIndex(
      (s, i) => i > 0 && s.offsetM - outboundPath.stops[i - 1].offsetM > 1000,
    );
    expect(gapIdx).toBeGreaterThan(0);
    const farStop = outboundPath.stops[gapIdx];
    const farOffset = farStop.offsetM - 500;
    const farPos = pointAt(outboundPath, farOffset);
    const enRoute = classifyNextStop(outboundPath, farOffset, farPos, 5);
    expect(enRoute.geofenceStatus).toBe('EN_ROUTE');
  });
});
