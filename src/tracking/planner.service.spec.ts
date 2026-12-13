import { ConfigService } from '@nestjs/config';
import { RoutesService } from '../routes/routes.service.js';
import { PlannerService } from './planner.service.js';
import { TrackingService } from './tracking.service.js';

describe('PlannerService (Dijkstra Multi-Route Trip Planner)', () => {
  let routes: RoutesService;
  let tracking: TrackingService;
  let planner: PlannerService;

  beforeEach(() => {
    routes = new RoutesService();
    tracking = new TrackingService(routes, new ConfigService());
    planner = new PlannerService(routes, tracking);
    planner.onModuleInit();
  });

  it('finds direct itineraries along Route 56 with road shape polylines', () => {
    const r56 = routes.findOne('AB056');
    const originStop = r56.directions.outbound.stops[0]; // Shero Meda
    const destStop = r56.directions.outbound.stops[r56.directions.outbound.stops.length - 1]; // Saris Abo

    const itineraries = planner.planTrip({
      fromStopId: originStop.id,
      toStopId: destStop.id,
      maxTransfers: 1,
      maxWalkMeters: 800,
    });

    expect(itineraries.length).toBeGreaterThan(0);
    const direct = itineraries.find((it) => it.transfers === 0);
    expect(direct).toBeDefined();
    const busLeg = direct?.legs.find((l) => l.type === 'BUS');
    expect(busLeg?.routeCode).toBe('AB056');
    expect(busLeg?.shape?.length).toBeGreaterThan(2);
    expect(direct?.totalDurationMinutes).toBeGreaterThan(5);
  });

  it('finds 1-transfer itineraries across Addis Ababa corridors within < 50ms', () => {
    const startMs = Date.now();
    // Shero Meda (North) to Ayat Chefe Condominium (East) via central transfer hub
    const itineraries = planner.planTrip({
      fromStopId: 'stop_shero_meda_2',
      toLat: 9.02032, // Megenagna Terminal area
      toLng: 38.80267,
      maxTransfers: 1,
      maxWalkMeters: 800,
    });
    const elapsed = Date.now() - startMs;

    expect(itineraries.length).toBeGreaterThan(0);
    expect(itineraries.length).toBeLessThanOrEqual(3);
    expect(itineraries.every((it) => it.transfers <= 1)).toBe(true);
    expect(elapsed).toBeLessThan(50);
  });

  it('indexes newly created admin routes dynamically', () => {
    const custom = routes.create({
      code: 'CUSTOM99',
      name: 'Test Express',
      stops: [
        { name: 'Express Start', lat: 9.105, lng: 38.855 },
        { name: 'Express End', lat: 9.115, lng: 38.865 },
      ],
    });
    const plans = planner.planTrip({
      fromStopId: custom.stops[0].id,
      toStopId: custom.stops[1].id,
      maxTransfers: 0,
      maxWalkMeters: 500,
    });
    expect(plans).toHaveLength(1);
    expect(plans[0].legs.find((l) => l.type === 'BUS')?.routeCode).toBe('CUSTOM99');
  });
});
