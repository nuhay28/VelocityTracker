import { OffRouteDetourMatcher } from './detourMapMatcher.js';
import {
  MemoryPingBackend,
  OfflinePingQueue,
  type QueuedDriverPing,
} from './offlinePingQueue.js';
import { RoutePolylineIndex } from './yangoRoadTracker.js';

const CORRIDOR = new RoutePolylineIndex([
  [38.7500, 9.0100],
  [38.7600, 9.0100],
]);

describe('OffRouteDetourMatcher & OfflinePingQueue', () => {
  it('ignores single GPS spikes >85m without triggering HMM calls', async () => {
    let hmmCalls = 0;
    const matcher = new OffRouteDetourMatcher(CORRIDOR, {
      fetchImpl: (async () => {
        hmmCalls += 1;
        return new Response(JSON.stringify({ code: 'Ok', matchings: [] }));
      }) as typeof fetch,
    });

    const r1 = await matcher.processFix({ lat: 9.0114, lon: 38.752, timestampMs: 1000 });
    const r2 = await matcher.processFix({ lat: 9.0100, lon: 38.753, timestampMs: 5000 });

    expect(r1.mode).toBe('corridor');
    expect(r2.mode).toBe('corridor');
    expect(hmmCalls).toBe(0);
  });

  it('triggers DETOUR_STARTED after 3 off-route fixes and DETOUR_CLEARED after 2 on-route fixes', async () => {
    let hmmCalls = 0;
    const matcher = new OffRouteDetourMatcher(CORRIDOR, {
      fetchImpl: (async () => {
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
      }) as typeof fetch,
    });

    await matcher.processFix({ lat: 9.0115, lon: 38.752, timestampMs: 1000 });
    await matcher.processFix({ lat: 9.0115, lon: 38.753, timestampMs: 5000 });
    const trigger = await matcher.processFix({ lat: 9.0115, lon: 38.754, timestampMs: 9000 });

    expect(trigger.mode).toBe('detour');
    expect(trigger.event).toBe('DETOUR_STARTED');
    expect(hmmCalls).toBe(1);
    expect(trigger.snappedCoord).toEqual([38.7540, 9.0115]);

    const rejoin1 = await matcher.processFix({ lat: 9.0100, lon: 38.756, timestampMs: 13000 });
    expect(rejoin1.mode).toBe('detour');

    const rejoin2 = await matcher.processFix({ lat: 9.0100, lon: 38.757, timestampMs: 17000 });
    expect(rejoin2.mode).toBe('corridor');
    expect(rejoin2.event).toBe('DETOUR_CLEARED');
  });

  it('buffers 40 offline pings in FIFO order and flushes batches of 25 on reconnect', async () => {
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
          expect('id' in p).toBe(false);
          deliveredTimestamps.push(p.recorded_at);
        }
      },
    });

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
      expect(res.sent).toBe(false);
    }

    expect(await queue.getQueuedCount()).toBe(40);

    online = true;
    const flushed = await queue.flush();
    expect(flushed.flushedCount).toBe(40);
    expect(flushed.remainingCount).toBe(0);
    expect(deliveredBatches).toEqual([25, 15]);

    for (let i = 1; i < deliveredTimestamps.length; i++) {
      expect(deliveredTimestamps[i] > deliveredTimestamps[i - 1]).toBe(true);
    }
  });
});
