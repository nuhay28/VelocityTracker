import assert from 'node:assert/strict';
import test from 'node:test';
import { OffRouteDetourMatcher } from './detourMapMatcher.ts';
import {
  MemoryPingBackend,
  OfflinePingQueue,
  type QueuedDriverPing,
} from './offlinePingQueue.ts';
import { RoutePolylineIndex } from './yangoRoadTracker.ts';

const CORRIDOR = new RoutePolylineIndex([
  [38.7500, 9.0100],
  [38.7600, 9.0100], // ~1.1 km straight eastbound corridor
]);

test('1. Single GPS spike >85m does NOT trigger HMM detour mode', async () => {
  let hmmCalls = 0;
  const matcher = new OffRouteDetourMatcher(CORRIDOR, {
    fetchImpl: (async () => {
      hmmCalls += 1;
      return new Response(JSON.stringify({ code: 'Ok', matchings: [] }));
    }) as typeof fetch,
  });

  // 1 noisy spike ~150m north, then back on corridor
  const r1 = await matcher.processFix({ lat: 9.0114, lon: 38.752, timestampMs: 1000 });
  const r2 = await matcher.processFix({ lat: 9.0100, lon: 38.753, timestampMs: 5000 });

  assert.equal(r1.mode, 'corridor');
  assert.equal(r2.mode, 'corridor');
  assert.equal(hmmCalls, 0);
});

test('2. 3 consecutive off-route fixes trigger HMM detour, and 2 on-route fixes rejoin corridor', async () => {
  let hmmCalls = 0;
  const mockOsrmFetch = (async () => {
    hmmCalls += 1;
    return new Response(
      JSON.stringify({
        code: 'Ok',
        matchings: [
          {
            confidence: 0.91,
            geometry: {
              coordinates: [
                [38.7520, 9.0115],
                [38.7540, 9.0115],
              ],
            },
          },
        ],
      }),
      { status: 200 },
    );
  }) as typeof fetch;

  const matcher = new OffRouteDetourMatcher(CORRIDOR, { fetchImpl: mockOsrmFetch });

  await matcher.processFix({ lat: 9.0115, lon: 38.752, timestampMs: 1000 });
  await matcher.processFix({ lat: 9.0115, lon: 38.753, timestampMs: 5000 });
  const trigger = await matcher.processFix({ lat: 9.0115, lon: 38.754, timestampMs: 9000 });

  assert.equal(trigger.mode, 'detour');
  assert.equal(trigger.event, 'DETOUR_STARTED');
  assert.equal(hmmCalls, 1);
  assert.deepEqual(trigger.snappedCoord, [38.7540, 9.0115]);

  // First ping back on corridor is NOT enough to clear (rejoin hysteresis = 2)
  const rejoin1 = await matcher.processFix({ lat: 9.0100, lon: 38.756, timestampMs: 13000 });
  assert.equal(rejoin1.mode, 'detour');

  // Second consecutive ping within 45m clears detour cleanly
  const rejoin2 = await matcher.processFix({ lat: 9.0100, lon: 38.757, timestampMs: 17000 });
  assert.equal(rejoin2.mode, 'corridor');
  assert.equal(rejoin2.event, 'DETOUR_CLEARED');
});

test('3. OfflinePingQueue buffers durably during outage and flushes chronologically in batches', async () => {
  let online = false;
  const deliveredBatches: number[] = [];
  const deliveredTimestamps: string[] = [];

  const queue = new OfflinePingQueue({
    backend: new MemoryPingBackend(),
    batchSize: 25,
    maxBufferedPings: 100,
    isOnline: () => online,
    sendBatch: async (batch) => {
      if (!online) throw new Error('Offline');
      deliveredBatches.push(batch.length);
      for (const p of batch) {
        assert.equal('id' in p, false);
        deliveredTimestamps.push(p.recorded_at);
      }
    },
  });

  // Push 40 pings while offline
  for (let i = 0; i < 40; i++) {
    const ping: QueuedDriverPing = {
      trip_id: 'trip_offline_01',
      bus_number: 'V-01',
      plate_number: 'AA-03-11223',
      lat: 9.01 + i * 0.0001,
      lon: 38.75 + i * 0.0001,
      speed_kmh: 22,
      heading: 90,
      accuracy_m: 8,
      crowd_level: 'medium',
      recorded_at: new Date(1_765_600_000_000 + i * 4000).toISOString(),
    };
    const res = await queue.enqueueAndSync(ping);
    assert.equal(res.sent, false);
  }

  assert.equal(await queue.getQueuedCount(), 40);

  // Reconnect and flush
  online = true;
  const flushed = await queue.flush();
  assert.equal(flushed.flushedCount, 40);
  assert.equal(flushed.remainingCount, 0);
  assert.deepEqual(deliveredBatches, [25, 15]);

  // Verify strict chronological FIFO ordering
  for (let i = 1; i < deliveredTimestamps.length; i++) {
    assert.ok(deliveredTimestamps[i] > deliveredTimestamps[i - 1]);
  }
});
