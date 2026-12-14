import { RoutesService } from '../routes/routes.service.js';
import { GraphService, makeSegmentId } from './graph.service.js';

describe('GraphService (Canonical Shared Stop & Segment Graph)', () => {
  let routes: RoutesService;
  let graph: GraphService;

  beforeEach(() => {
    routes = new RoutesService();
    graph = new GraphService(routes);
    graph.onModuleInit();
  });

  it('indexes canonical stops and shared multi-route corridor segments across 211 routes', () => {
    const stats = graph.getStats();
    expect(stats.totalStops).toBe(1194);
    expect(stats.totalSegments).toBeGreaterThan(2000);
    expect(stats.sharedMultiRouteSegments).toBeGreaterThan(500);
    expect(stats.topSharedSegments).toHaveLength(20);
    expect(stats.topSharedSegments[0].sharedByRoutes.length).toBeGreaterThanOrEqual(
      stats.topSharedSegments[1].sharedByRoutes.length,
    );

    const sharedMekanisa = graph.getSegment(makeSegmentId('stop_german_square_3', 'stop_mekanisa_1'));
    expect(sharedMekanisa).toBeDefined();
    expect(sharedMekanisa?.sharedByRoutes.length).toBeGreaterThanOrEqual(10);
  });

  it('filters segments via querySegments({ q, sharedOnly, limit })', () => {
    const filtered = graph.querySegments({ q: 'Mekanisa', sharedOnly: true, limit: 5 });
    expect(filtered.length).toBeGreaterThan(0);
    expect(filtered.length).toBeLessThanOrEqual(5);
    expect(filtered.every((seg) => new Set(seg.sharedByRoutes.map((r) => r.routeCode)).size >= 2)).toBe(
      true,
    );
  });

  it('composes a new route reusing existing shared segments and updates graph & RoutesService', () => {
    // stop_shero_meda_2 -> stop_6_kilo_1 (Wait: V-01 inbound has shero_meda_2 -> 6_kilo_1 -> arat_kilo_6 -> estifanos_2!)
    const seg1Before = graph.getSegment(makeSegmentId('stop_shero_meda_2', 'stop_6_kilo_1'));
    expect(seg1Before).toBeDefined();
    const prevCount = seg1Before?.sharedByRoutes.length ?? 0;

    const result = graph.composeRoute({
      code: 'VT-101',
      name: 'Shiro Meda - Estifanos Express',
      orderedStopIds: [
        'stop_shero_meda_2',
        'stop_6_kilo_1',
        'stop_arat_kilo_6',
        'stop_estifanos_2',
        'stop_edna_mall_1',
      ],
      operator: 'VelocityTrack',
      headwayMinutes: 10,
    });

    expect(result.reusedSegmentsCount).toBe(4);
    expect(result.newSegmentsCount).toBe(0);
    expect(result.route.code).toBe('VT-101');
    expect(routes.findOne('VT-101').stops).toHaveLength(5);

    const seg1After = graph.getSegment(makeSegmentId('stop_shero_meda_2', 'stop_6_kilo_1'));
    expect(seg1After?.sharedByRoutes.length).toBe(prevCount + 1);
    expect(seg1After?.sharedByRoutes.some((r) => r.routeCode === 'VT-101')).toBe(true);
  });
});
