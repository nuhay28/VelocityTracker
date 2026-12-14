import test from 'node:test';
import assert from 'node:assert/strict';
import {
  haversineM,
  RoutePolylineIndex,
  YangoVehicleTracker,
  type LngLat,
} from './yangoRoadTracker.ts';

// 90-degree Addis Ababa street turn (east along Meskel corridor, then north)
const CORNER_POLYLINE: LngLat[] = [
  [38.7500, 9.0100],
  [38.7520, 9.0100], // ~220m East (apex corner)
  [38.7520, 9.0120], // ~222m North
];

test('1. Noisy GPS Snapping: +/-14m perpendicular error snaps cleanly onto the road polyline', () => {
  const index = new RoutePolylineIndex(CORNER_POLYLINE);
  const tracker = new YangoVehicleTracker(index);

  // Midpoint on eastbound road is [38.7510, 9.0100]; perturb north by ~14m (+0.000126 deg lat)
  const sample = tracker.pushGpsFix({
    lat: 9.010126,
    lon: 38.7510,
    speedKmh: 28,
    timestampMs: 10_000,
  });

  assert.equal(sample.offRoute, false);
  assert.ok(sample.lateralErrorM >= 12 && sample.lateralErrorM <= 16, `Unexpected error ${sample.lateralErrorM}`);

  const pose = tracker.getPoseAt(13_500)!;
  assert.ok(pose !== null);
  assert.ok(Math.abs(pose.lat - 9.0100) < 0.00001, 'Snapped Y coordinate must stay locked on road latitude');
  assert.ok(Math.abs(pose.lon - 38.7510) < 0.00003, 'Snapped X coordinate must match projection');
});

test('2. Monotonic Anti-Backward Guard: -20m noisy backward GPS jump does not move bus backward', () => {
  const index = new RoutePolylineIndex(CORNER_POLYLINE);
  const tracker = new YangoVehicleTracker(index);

  const first = tracker.pushGpsFix({
    lat: 9.0100,
    lon: 38.7512,
    speedKmh: 25,
    timestampMs: 10_000,
  });

  // Noisy GPS bounces backward ~20m west
  const second = tracker.pushGpsFix({
    lat: 9.01002,
    lon: 38.75102,
    speedKmh: 25,
    timestampMs: 14_000,
  });

  assert.ok(
    second.distAlongRouteM >= first.distAlongRouteM,
    `Expected monotonic forward dist >= ${first.distAlongRouteM}, got ${second.distAlongRouteM}`,
  );
});

test('3. Curved Corner Interpolation: midpoint between pre-turn and post-turn fixes stays on road apex (never diagonal shortcut)', () => {
  const index = new RoutePolylineIndex(CORNER_POLYLINE);
  const tracker = new YangoVehicleTracker(index, { playbackDelayMs: 3500 });

  // Pre-turn fix (~110m from corner) at t = 10_000
  tracker.pushGpsFix({
    lat: 9.0100,
    lon: 38.7510,
    speedKmh: 36,
    timestampMs: 10_000,
  });

  // Post-turn fix (~110m north of corner) at t = 14_000
  tracker.pushGpsFix({
    lat: 9.0110,
    lon: 38.7520,
    speedKmh: 36,
    timestampMs: 14_000,
  });

  // Render timestamp = midpoint (12_000) + playbackDelay (3500) => nowMs = 15_500
  const midPose = tracker.getPoseAt(15_500)!;
  assert.ok(midPose !== null);

  // Straight diagonal shortcut would pass through [38.7515, 9.0105] (~39m from corner apex [38.7520, 9.0100])
  const distFromCornerApexM = haversineM([midPose.lon, midPose.lat], [38.7520, 9.0100]);
  assert.ok(
    distFromCornerApexM < 6,
    `Expected interpolated pose near corner apex (<6m), got ${distFromCornerApexM.toFixed(1)}m at [${midPose.lon}, ${midPose.lat}]`,
  );
});

test('4. Soft Dead-Reckoning: 4s after last ping overrun coasts smoothly along route without exceeding totalLengthM', () => {
  const index = new RoutePolylineIndex(CORNER_POLYLINE);
  const tracker = new YangoVehicleTracker(index, {
    playbackDelayMs: 3500,
    maxDeadReckonSec: 5,
  });

  tracker.pushGpsFix({ lat: 9.0100, lon: 38.7503, speedKmh: 36, timestampMs: 10_000 });
  const lastSample = tracker.pushGpsFix({
    lat: 9.0100,
    lon: 38.7507,
    speedKmh: 36,
    timestampMs: 14_000,
  });

  // Render at 14_000 + playbackDelay (3500) + 4000ms outage = 21_500
  const coastPose = tracker.getPoseAt(21_500)!;
  assert.ok(coastPose !== null);
  assert.equal(coastPose.mode, 'dead_reckoning');
  assert.ok(
    coastPose.distAlongRouteM > lastSample.distAlongRouteM,
    'Dead reckoning should advance smoothly forward along corridor',
  );
  assert.ok(
    coastPose.distAlongRouteM <= index.totalLengthM,
    'Dead reckoning must never overshoot polyline end',
  );
});
