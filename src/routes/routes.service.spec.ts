import { RoutesService } from './routes.service.js';

describe('RoutesService', () => {
  let routes: RoutesService;

  beforeEach(() => {
    routes = new RoutesService();
  });

  it('loads the full Addis Ababa transit dataset with terminals, stops, and routes', () => {
    const stats = routes.getStats();
    expect(stats.routesCount).toBe(211);
    expect(stats.stopsCount).toBe(1194);
    expect(stats.terminalsCount).toBe(42);
  });

  it('resolves Route 56 backward-compatibly by "56" and "AB056" and Route 1 by "1"', () => {
    const byShort = routes.findByCode('56');
    const byFull = routes.findByCode('AB056');
    expect(byShort).toBeDefined();
    expect(byFull).toBeDefined();
    expect(byShort?.id).toBe(byFull?.id);
    expect(byShort?.code).toBe('AB056');
    expect(byShort?.directions.outbound.shape.length).toBeGreaterThan(10);
    expect(byShort?.directions.inbound.shape.length).toBeGreaterThan(10);

    const route1 = routes.findOne('1');
    expect(route1.code).toBe('AB001');

    const sh27 = routes.findOne('SH027');
    expect(sh27.operator).toBe('Sheger');

    const v01 = routes.findOne('V-01');
    expect(v01.operator).toBe('Green Addis');
    expect(v01.fareEtb).toBe(15);
  });

  it('compacts shapes by default in findAll and supports search/operator filters', () => {
    const compact = routes.findAll({ operator: 'Sheger' });
    expect(compact.length).toBe(72);
    expect(compact[0].directions.outbound.shape).toEqual([]);

    const withShape = routes.findAll({ search: 'Saris Abo', includeShape: true });
    expect(withShape.some((r) => r.code === 'AB056')).toBe(true);
    expect(withShape[0].directions.outbound.shape.length).toBeGreaterThan(0);
  });

  it('returns terminals sorted by routeCount desc with Google/Amharic metadata and searches stops', () => {
    const terminals = routes.getTerminals();
    expect(terminals.length).toBe(42);
    const ayertena = terminals.find((t) => t.id === 'term_ayertena');
    expect(ayertena).toBeDefined();
    expect(ayertena?.plusCode).toBe('XMQW+GM8');
    expect(ayertena?.googleHubName).toBe('Ayertena Bus Station');
    expect(ayertena?.networkRole).toBeTruthy();
    expect(ayertena?.nameAm).toBeTruthy();

    for (let i = 1; i < terminals.length; i++) {
      expect(terminals[i - 1].routeCount).toBeGreaterThanOrEqual(terminals[i].routeCount);
    }

    const nearMeskel = routes.searchStops({ lat: 9.0105, lng: 38.7615, limit: 5 });
    expect(nearMeskel).toHaveLength(5);
    expect(nearMeskel[0].distanceMeters).toBeLessThanOrEqual(nearMeskel[1].distanceMeters ?? 0);

    const byName = routes.searchStops({ q: 'Megenagna', limit: 10 });
    expect(byName.length).toBeGreaterThan(0);
    expect(byName.every((s) => s.name.toLowerCase().includes('megenagna') || s.corridor.toLowerCase().includes('megenagna'))).toBe(true);
  });
});
