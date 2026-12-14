import {
  haversineM,
  RoutePolylineIndex,
  YangoVehicleTracker,
  type LngLat,
} from './yangoRoadTracker.js';

const CORNER_POLYLINE: LngLat[] = [
  [38.7500, 9.0100],
  [38.7520, 9.0100],
  [38.7520, 9.0120],
];

describe('yangoRoadTracker (60fps Polyline-Locked Motion Engine)', () => {
  it('snaps +/-14m perpendicular GPS noise cleanly onto the corridor', () => {
    const index = new RoutePolylineIndex(CORNER_POLYLINE);
    const tracker = new YangoVehicleTracker(index);

    const sample = tracker.pushGpsFix({
      lat: 9.010126,
      lon: 38.7510,
      speedKmh: 28,
      timestampMs: 10_000,
    });

    expect(sample.offRoute).toBe(false);
    expect(sample.lateralErrorM).toBeGreaterThanOrEqual(12);
    expect(sample.lateralErrorM).toBeLessThanOrEqual(16);

    const pose = tracker.getPoseAt(13_500)!;
    expect(Math.abs(pose.lat - 9.01)).toBeLessThan(0.00001);
  });

  it('rejects noisy backward GPS jumps via monotonic forward corridor window', () => {
    const index = new RoutePolylineIndex(CORNER_POLYLINE);
    const tracker = new YangoVehicleTracker(index);

    const first = tracker.pushGpsFix({
      lat: 9.0100,
      lon: 38.7512,
      speedKmh: 25,
      timestampMs: 10_000,
    });
    const second = tracker.pushGpsFix({
      lat: 9.01002,
      lon: 38.75102,
      speedKmh: 25,
      timestampMs: 14_000,
    });

    expect(second.distAlongRouteM).toBeGreaterThanOrEqual(first.distAlongRouteM);
  });

  it('interpolates 90-degree turns along the road apex instead of cutting corners', () => {
    const index = new RoutePolylineIndex(CORNER_POLYLINE);
    const tracker = new YangoVehicleTracker(index, { playbackDelayMs: 3500 });

    tracker.pushGpsFix({ lat: 9.0100, lon: 38.7510, speedKmh: 36, timestampMs: 10_000 });
    tracker.pushGpsFix({ lat: 9.0110, lon: 38.7520, speedKmh: 36, timestampMs: 14_000 });

    const midPose = tracker.getPoseAt(15_500)!;
    const distFromCornerApexM = haversineM([midPose.lon, midPose.lat], [38.7520, 9.0100]);
    expect(distFromCornerApexM).toBeLessThan(6);
  });

  it('coasts along route in dead_reckoning mode on 4s GPS outage without overshooting', () => {
    const index = new RoutePolylineIndex(CORNER_POLYLINE);
    const tracker = new YangoVehicleTracker(index, {
      playbackDelayMs: 3500,
      maxDeadReckonSec: 5,
    });

    tracker.pushGpsFix({ lat: 9.0100, lon: 38.7503, speedKmh: 36, timestampMs: 10_000 });
    const last = tracker.pushGpsFix({
      lat: 9.0100,
      lon: 38.7507,
      speedKmh: 36,
      timestampMs: 14_000,
    });

    const pose = tracker.getPoseAt(21_500)!;
    expect(pose.mode).toBe('dead_reckoning');
    expect(pose.distAlongRouteM).toBeGreaterThan(last.distAlongRouteM);
    expect(pose.distAlongRouteM).toBeLessThanOrEqual(index.totalLengthM);
  });
});
