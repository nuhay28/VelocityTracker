import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { createHmac } from 'crypto';
import { unlinkSync } from 'fs';
import { join } from 'path';
import sharp from 'sharp';
import { io, Socket } from 'socket.io-client';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter.js';
import { ResponseInterceptor } from '../src/common/interceptors/response.interceptor.js';

interface ApiEnvelope<T> {
  success: boolean;
  data: T;
}

describe('VelocityTrack API (e2e)', () => {
  let app: INestApplication<App>;
  let baseUrl: string;
  let adminToken: string;
  let driverToken: string;
  let ticketerToken: string;
  let passengerToken: string;
  let bus56Id: string;
  let bus56HwId: string;

  beforeAll(async () => {
    process.env.JWT_SECRET = 'e2e-test-jwt-secret-99999999';
    process.env.ADMIN_EMAIL = 'admin@velocitytrack.et';
    process.env.ADMIN_PASSWORD = 'AdminE2ePassword123!';
    process.env.SEED_DEMO_CREW = 'true';
    process.env.DEMO_USER_PASSWORD = 'VelocityDemo123!';
    process.env.DEVICE_INGEST_SECRET = 'e2e-device-secret';
    process.env.SIMULATOR_ENABLED = 'true';
    process.env.SIMULATOR_SPEEDUP = '1';
    process.env.WATCHDOG_ENABLED = 'false';
    process.env.GEMINI_API_KEY = '';
    process.env.ANTHROPIC_API_KEY = '';

    const { AppModule } = await import('../src/app.module.js');

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new ResponseInterceptor());
    await app.init();
    await app.listen(0);
    baseUrl = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  it('serves GET /health with full transit network stats', async () => {
    const res = await request(app.getHttpServer()).get('/health').expect(200);
    const body = res.body as ApiEnvelope<{
      status: string;
      service: string;
      routesCount: number;
      stopsCount: number;
      terminalsCount: number;
      activeBuses: number;
    }>;
    expect(body.success).toBe(true);
    expect(body.data.status).toBe('ok');
    expect(body.data.service).toBe('VelocityTrack API');
    expect(body.data.routesCount).toBe(211);
    expect(body.data.stopsCount).toBe(1194);
    expect(body.data.terminalsCount).toBe(42);
    expect(body.data.activeBuses).toBeGreaterThanOrEqual(40);
  });

  it('browses routes, terminals, stops, and resolves Route 56, SH027, and Green Addis V-01 with shapes', async () => {
    const listRes = await request(app.getHttpServer()).get('/routes').expect(200);
    const routesBody = listRes.body as ApiEnvelope<Array<{ code: string; directions: { outbound: { shape: unknown[] } } }>>;
    expect(routesBody.data).toHaveLength(211);
    expect(routesBody.data[0].directions.outbound.shape).toEqual([]);

    const r56Res = await request(app.getHttpServer()).get('/routes/56').expect(200);
    const r56Body = r56Res.body as ApiEnvelope<{ code: string; directions: { outbound: { shape: unknown[] } } }>;
    expect(r56Body.data.code).toBe('AB056');
    expect(r56Body.data.directions.outbound.shape.length).toBeGreaterThan(10);

    const sh27Res = await request(app.getHttpServer()).get('/routes/SH027').expect(200);
    expect((sh27Res.body as ApiEnvelope<{ operator: string }>).data.operator).toBe('Sheger');

    const v01Res = await request(app.getHttpServer()).get('/routes/V-01').expect(200);
    expect((v01Res.body as ApiEnvelope<{ operator: string; fareEtb: number }>).data.operator).toBe('Green Addis');

    const termRes = await request(app.getHttpServer()).get('/routes/terminals').expect(200);
    const terms = (termRes.body as ApiEnvelope<Array<{
      id: string;
      nameAm?: string;
      plusCode?: string;
      googleHubName?: string;
      networkRole?: string;
    }>>).data;
    expect(terms).toHaveLength(42);
    expect(terms.some((t) => Boolean(t.nameAm))).toBe(true);
    const ayertena = terms.find((t) => t.id === 'term_ayertena');
    expect(ayertena?.plusCode).toBe('XMQW+GM8');
    expect(ayertena?.googleHubName).toBe('Ayertena Bus Station');
    expect(ayertena?.networkRole).toBeTruthy();

    const stopRes = await request(app.getHttpServer())
      .get('/routes/stops?q=Meskel&limit=10')
      .expect(200);
    expect((stopRes.body as ApiEnvelope<Array<{ name: string }>>).data.length).toBeGreaterThan(0);
  });

  it('enforces registration role rules, logs in seeded crew, and filters GET /users?role=', async () => {
    // Admin self-registration must be rejected
    await request(app.getHttpServer())
      .post('/auth/register')
      .send({
        name: 'Blocked Admin',
        email: 'bad-admin@velocitytrack.et',
        password: 'Password123!',
        role: 'admin',
      })
      .expect(400);

    // Ticketer self-registration succeeds
    const regTicketer = await request(app.getHttpServer())
      .post('/auth/register')
      .send({
        name: 'New Ticketer',
        email: 'new-ticketer@velocitytrack.et',
        password: 'Password123!',
        role: 'ticketer',
      })
      .expect(201);
    expect((regTicketer.body as ApiEnvelope<{ passwordHash?: string; role: string }>).data.passwordHash).toBeUndefined();
    expect((regTicketer.body as ApiEnvelope<{ role: string }>).data.role).toBe('ticketer');

    const adminLogin = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'admin@velocitytrack.et', password: 'AdminE2ePassword123!' })
      .expect(200);
    adminToken = (adminLogin.body as ApiEnvelope<{ accessToken: string }>).data.accessToken;

    const driverLogin = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'driver56@velocitytrack.et', password: 'VelocityDemo123!' })
      .expect(200);
    driverToken = (driverLogin.body as ApiEnvelope<{ accessToken: string }>).data.accessToken;

    const ticketerLogin = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'ticketer56@velocitytrack.et', password: 'VelocityDemo123!' })
      .expect(200);
    ticketerToken = (ticketerLogin.body as ApiEnvelope<{ accessToken: string }>).data.accessToken;

    const riderLogin = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'rider@velocitytrack.et', password: 'VelocityDemo123!' })
      .expect(200);
    passengerToken = (riderLogin.body as ApiEnvelope<{ accessToken: string }>).data.accessToken;

    await request(app.getHttpServer())
      .post('/tracking/telemetry/ping')
      .set('Authorization', `Bearer ${passengerToken}`)
      .send({ busId: 'not-a-vehicle' })
      .expect(403);

    await request(app.getHttpServer())
      .get('/tracking/admin/fleet-health')
      .set('Authorization', `Bearer ${driverToken}`)
      .expect(403);

    // Non-admin blocked from GET /users
    await request(app.getHttpServer())
      .get('/users')
      .set('Authorization', `Bearer ${passengerToken}`)
      .expect(403);

    const ticketersRes = await request(app.getHttpServer())
      .get('/users?role=ticketer')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    const ticketers = (ticketersRes.body as ApiEnvelope<Array<{ id: string; role: string; passwordHash?: string }>>).data;
    expect(ticketers.length).toBeGreaterThanOrEqual(3);
    expect(ticketers.every((u) => u.role === 'ticketer' && u.passwordHash === undefined)).toBe(true);

    // Admin can assign ticketer & telemetry devices to a bus
    const busListRes = await request(app.getHttpServer()).get('/buses?routeCode=56').expect(200);
    const bus56003 = (busListRes.body as ApiEnvelope<Array<{ id: string; plateNumber: string }>>).data.find(
      (b) => b.plateNumber === 'AA-56003',
    );
    expect(bus56003).toBeDefined();
    await request(app.getHttpServer())
      .patch(`/buses/${bus56003?.id}/ticketer`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ ticketerId: ticketers[0].id })
      .expect(200);
    await request(app.getHttpServer())
      .patch(`/buses/${bus56003?.id}/telemetry-devices`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ hardwareDeviceId: 'VT-HW-5603', bleBeaconId: 'VT-BLE-5603' })
      .expect(200);
  });

  it('retrieves assigned buses, runs BLE pairing, crew ping, handover, hardware ping, and fleet health', async () => {
    const assignedRes = await request(app.getHttpServer())
      .get('/buses/my-assigned')
      .set('Authorization', `Bearer ${driverToken}`)
      .expect(200);
    const assigned = (assignedRes.body as ApiEnvelope<Array<{ id: string; plateNumber: string; hardwareDeviceId: string | null }>>).data;
    const bus56 = assigned.find((b) => b.plateNumber === 'AA-56001');
    expect(bus56).toBeDefined();
    bus56Id = bus56?.id ?? '';
    bus56HwId = bus56?.hardwareDeviceId ?? 'VT-HW-5601';

    // 1. Driver BLE challenge & pair
    const challengeRes = await request(app.getHttpServer())
      .post('/tracking/ble/challenge')
      .set('Authorization', `Bearer ${driverToken}`)
      .send({ busId: bus56Id })
      .expect(200);
    const challenge = (challengeRes.body as ApiEnvelope<{ challengeId: string; nonce: string }>).data;

    const bleSig = createHmac('sha256', 'e2e-device-secret').update(challenge.nonce).digest('hex');
    const pairRes = await request(app.getHttpServer())
      .post('/tracking/ble/pair')
      .set('Authorization', `Bearer ${driverToken}`)
      .send({
        busId: bus56Id,
        challengeId: challenge.challengeId,
        beaconId: 'VT-BLE-5601',
        rssi: -60,
        signature: bleSig,
      })
      .expect(200);
    expect((pairRes.body as ApiEnvelope<{ activeSource: string }>).data.activeSource).toBe('BLE_VEHICLE_LINK');

    // 2. Driver ping + Ticketer heartbeat + Manual handover
    const pingRes = await request(app.getHttpServer())
      .post('/tracking/telemetry/ping')
      .set('Authorization', `Bearer ${driverToken}`)
      .send({
        busId: bus56Id,
        lat: 9.0345,
        lng: 38.7625,
        speedMps: 6,
        batteryPct: 82,
        signalQuality: 'good',
        bleConnected: true,
      })
      .expect(200);
    expect((pingRes.body as ApiEnvelope<{ position: { isSimulated: boolean; source: string } }>).data.position.isSimulated).toBe(false);

    // Signatureless passive BLE pairing must NOT bypass distant anti-spoof takeover
    const passiveChallenge = (
      (
        await request(app.getHttpServer())
          .post('/tracking/ble/challenge')
          .set('Authorization', `Bearer ${ticketerToken}`)
          .send({ busId: bus56Id })
          .expect(200)
      ).body as ApiEnvelope<{ challengeId: string }>
    ).data;

    await request(app.getHttpServer())
      .post('/tracking/ble/pair')
      .set('Authorization', `Bearer ${ticketerToken}`)
      .send({
        busId: bus56Id,
        challengeId: passiveChallenge.challengeId,
        beaconId: 'VT-BLE-5601',
        rssi: -68,
      })
      .expect(200);

    await request(app.getHttpServer())
      .post('/tracking/crew/takeover')
      .set('Authorization', `Bearer ${ticketerToken}`)
      .send({ busId: bus56Id, lat: 8.85, lng: 38.89, bleConnected: true })
      .expect(403);

    await request(app.getHttpServer())
      .post('/tracking/crew/heartbeat')
      .set('Authorization', `Bearer ${ticketerToken}`)
      .send({ busId: bus56Id, armed: true, batteryPct: 92, signalQuality: 'good' })
      .expect(200);

    const handoverRes = await request(app.getHttpServer())
      .post('/tracking/crew/handover')
      .set('Authorization', `Bearer ${driverToken}`)
      .send({ busId: bus56Id, reason: 'Driver swapping shift' })
      .expect(200);
    expect((handoverRes.body as ApiEnvelope<{ activeSource: string }>).data.activeSource).toBe('TICKETER_FAILOVER');

    // 3. Hardware ping guard check (timestamped HMAC, anti-replay, stale timestamp block)
    await request(app.getHttpServer())
      .post('/tracking/hardware/ping')
      .send({ hardwareDeviceId: bus56HwId, lat: 9.0105, lng: 38.7615 })
      .expect(401);

    const hwTs = String(Date.now());
    const hwSig = createHmac('sha256', 'e2e-device-secret')
      .update(`${bus56HwId}:${hwTs}:9.0105:38.7615`)
      .digest('hex');

    // Stale >300s timestamp rejected
    const staleTs = String(Date.now() - 400_000);
    const staleSig = createHmac('sha256', 'e2e-device-secret')
      .update(`${bus56HwId}:${staleTs}:9.0105:38.7615`)
      .digest('hex');
    await request(app.getHttpServer())
      .post('/tracking/hardware/ping')
      .set('X-Device-Timestamp', staleTs)
      .set('X-Device-Signature', staleSig)
      .send({ hardwareDeviceId: bus56HwId, lat: 9.0105, lng: 38.7615, speedMps: 7 })
      .expect(401);

    const hwRes = await request(app.getHttpServer())
      .post('/tracking/hardware/ping')
      .set('X-Device-Timestamp', hwTs)
      .set('X-Device-Signature', hwSig)
      .send({ hardwareDeviceId: bus56HwId, lat: 9.0105, lng: 38.7615, speedMps: 7 })
      .expect(200);
    expect((hwRes.body as ApiEnvelope<{ activeSource: string }>).data.activeSource).toBe('HARDWARE_GPS');

    // Exact replay of the same signed hardware frame must fail with 401
    await request(app.getHttpServer())
      .post('/tracking/hardware/ping')
      .set('X-Device-Timestamp', hwTs)
      .set('X-Device-Signature', hwSig)
      .send({ hardwareDeviceId: bus56HwId, lat: 9.0105, lng: 38.7615, speedMps: 7 })
      .expect(401);

    // 4. Signed report photo URL gating (403 unsigned, 200 signed)
    const reportImg = await sharp({
      create: { width: 2, height: 2, channels: 3, background: { r: 20, g: 100, b: 220 } },
    })
      .png()
      .toBuffer();
    const reportCreateRes = await request(app.getHttpServer())
      .post('/reports')
      .set('Authorization', `Bearer ${passengerToken}`)
      .field('busId', bus56Id)
      .field('type', 'delay')
      .field('description', 'Bus held at Piassa junction')
      .attach('file', reportImg, 'evidence.png')
      .expect(201);
    const createdReport = (reportCreateRes.body as ApiEnvelope<{ photoUrl: string | null }>).data;
    expect(createdReport.photoUrl).toMatch(/^\/uploads\/rpt-/);
    const signedPath = createdReport.photoUrl!;
    const unsignedPath = signedPath.split('?')[0];
    await request(app.getHttpServer()).get(unsignedPath).expect(403);
    await request(app.getHttpServer()).get(signedPath).expect(200);
    try {
      unlinkSync(join(process.cwd(), 'uploads', unsignedPath.split('/').pop()!));
    } catch {}

    // 4. Admin fleet health snapshot
    const healthRes = await request(app.getHttpServer())
      .get('/tracking/admin/fleet-health')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    const fleet = (healthRes.body as ApiEnvelope<{ summary: { liveHardware: number } }>).data;
    expect(fleet.summary.liveHardware).toBeGreaterThanOrEqual(1);
  });

  it('plans multi-route trips, computes nearest buses, and answers assistant queries', async () => {
    const nearestRes = await request(app.getHttpServer())
      .get('/tracking/nearest?routeCode=56&direction=outbound&lat=9.0105&lng=38.7615')
      .expect(200);
    const nearestBody = (nearestRes.body as ApiEnvelope<{
      route: { code: string };
      stop: { name: string };
      buses: Array<{
        busId: string;
        etaMinutes: number;
        mlEtaMinutes?: number;
        mlEtaSeconds?: number;
        etaModel?: string;
      }>;
    }>).data;
    expect(nearestBody.route.code).toBe('AB056');
    expect(nearestBody.stop.name).toBeTruthy();
    expect(Array.isArray(nearestBody.buses)).toBe(true);
    if (nearestBody.buses.length > 0) {
      expect(typeof nearestBody.buses[0].mlEtaMinutes).toBe('number');
      expect(nearestBody.buses[0].etaModel).toBe('ml');
    }

    const planRes = await request(app.getHttpServer())
      .get('/tracking/plan?fromStopId=stop_shero_meda_2&toLat=9.02032&toLng=38.80267')
      .expect(200);
    const plans = (planRes.body as ApiEnvelope<Array<{ legs: unknown[] }>>).data;
    expect(plans.length).toBeGreaterThan(0);

    const askRes = await request(app.getHttpServer())
      .post('/assistant/ask')
      .set('Authorization', `Bearer ${passengerToken}`)
      .send({
        routeCode: '56',
        direction: 'outbound',
        lat: 9.0105,
        lng: 38.7615,
        question: 'When is the next bus coming?',
      })
      .expect(200);
    const askBody = (askRes.body as ApiEnvelope<{ source: string; answer: string }>).data;
    expect(askBody.source).toBe('fallback');
    expect(typeof askBody.answer).toBe('string');

    const gtfsRtRes = await request(app.getHttpServer())
      .get('/tracking/gtfs-rt/vehicle-positions')
      .expect(200);
    const gtfsRtBody = (gtfsRtRes.body as ApiEnvelope<{
      header: { gtfs_realtime_version: string };
      entity: Array<{ id: string }>;
    }>).data;
    expect(gtfsRtBody.header.gtfs_realtime_version).toBe('2.0');
    expect(gtfsRtBody.entity.length).toBeGreaterThanOrEqual(40);
  });

  it('allows sustained 2s crew telemetry pings above 30 req/min without HTTP 429', async () => {
    for (let i = 0; i < 35; i++) {
      await request(app.getHttpServer())
        .post('/tracking/telemetry/ping')
        .set('Authorization', `Bearer ${driverToken}`)
        .send({
          busId: bus56Id,
          lat: 9.0345 + i * 0.0001,
          lng: 38.7625,
          speedMps: 6,
          batteryPct: 80,
          signalQuality: 'good',
          crowdLevel: 'medium',
        })
        .expect(200);
    }
  });

  it('supports Socket.IO route subscription and authenticated admin/crew events', async () => {
    const passengerSocket: Socket = io(baseUrl, { transports: ['websocket'] });
    await new Promise<void>((resolve) => passengerSocket.on('connect', () => resolve()));

    const subAck = await new Promise<{ ok: boolean; positions: unknown[] }>((resolve) => {
      passengerSocket.emit('subscribe', { routeCode: '56' }, (ack: { ok: boolean; positions: unknown[] }) => {
        resolve(ack);
      });
    });
    expect(subAck.ok).toBe(true);
    expect(subAck.positions.length).toBe(6);

    const allAck = await new Promise<{ ok: boolean; positions: unknown[] }>((resolve) => {
      passengerSocket.emit('subscribe', { routeCode: 'all' }, (ack: { ok: boolean; positions: unknown[] }) => resolve(ack));
    });
    expect(allAck.ok).toBe(true);
    expect(allAck.positions.length).toBeGreaterThanOrEqual(36);
    passengerSocket.disconnect();

    const driverSocket: Socket = io(baseUrl, {
      transports: ['websocket'],
      auth: { token: driverToken },
    });
    await new Promise<void>((resolve) => driverSocket.on('connect', () => resolve()));
    const regAck = await new Promise<{ ok: boolean; busId: string }>((resolve) => {
      driverSocket.emit('crew:register', { busId: bus56Id }, (ack: { ok: boolean; busId: string }) => resolve(ack));
    });
    expect(regAck.ok).toBe(true);
    expect(regAck.busId).toBe(bus56Id);
    driverSocket.disconnect();

    const adminSocket: Socket = io(baseUrl, {
      transports: ['websocket'],
      auth: { token: adminToken },
    });
    await new Promise<void>((resolve) => adminSocket.on('connect', () => resolve()));
    const adminAck = await new Promise<{ ok: boolean; snapshot: { summary: { totalBuses: number } } }>((resolve) => {
      adminSocket.emit('admin:subscribe-fleet', {}, (ack: { ok: boolean; snapshot: { summary: { totalBuses: number } } }) =>
        resolve(ack),
      );
    });
    expect(adminAck.ok).toBe(true);
    expect(adminAck.snapshot.summary.totalBuses).toBeGreaterThanOrEqual(36);
    adminSocket.disconnect();
  });

  it('exposes canonical shared graph, composes routes reusing shared segments, and serves ML ETA predictions', async () => {
    const graphStatsRes = await request(app.getHttpServer()).get('/graph/stats').expect(200);
    const graphStats = (graphStatsRes.body as ApiEnvelope<{
      totalStops: number;
      totalSegments: number;
      sharedMultiRouteSegments: number;
      topSharedSegments: Array<{ segmentId: string }>;
    }>).data;
    expect(graphStats.totalStops).toBe(1194);
    expect(graphStats.sharedMultiRouteSegments).toBeGreaterThan(500);
    expect(graphStats.topSharedSegments).toHaveLength(20);

    const segsRes = await request(app.getHttpServer())
      .get('/graph/segments?sharedOnly=true&limit=10')
      .expect(200);
    expect((segsRes.body as ApiEnvelope<unknown[]>).data).toHaveLength(10);

    // Non-admin cannot compose routes
    await request(app.getHttpServer())
      .post('/routes/compose')
      .set('Authorization', `Bearer ${passengerToken}`)
      .send({
        code: 'VT-NOPE',
        name: 'Forbidden Route',
        orderedStopIds: ['stop_shero_meda_2', 'stop_6_kilo_1'],
      })
      .expect(403);

    // Admin composes a new route reusing shared segments
    const composeRes = await request(app.getHttpServer())
      .post('/routes/compose')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        code: 'VT-E2E',
        name: 'Shiro Meda - Edna Mall Express',
        orderedStopIds: [
          'stop_shero_meda_2',
          'stop_6_kilo_1',
          'stop_arat_kilo_6',
          'stop_estifanos_2',
          'stop_edna_mall_1',
        ],
        headwayMinutes: 10,
      })
      .expect(201);
    const composed = (composeRes.body as ApiEnvelope<{
      route: { code: string };
      reusedSegmentsCount: number;
      newSegmentsCount: number;
    }>).data;
    expect(composed.route.code).toBe('VT-E2E');
    expect(composed.reusedSegmentsCount).toBe(4);
    expect(composed.newSegmentsCount).toBe(0);

    await request(app.getHttpServer()).get('/routes/VT-E2E').expect(200);

    // ML status, heatmap, route ETA prediction, retrain, replay-week
    const mlStatusRes = await request(app.getHttpServer()).get('/ml/status').expect(200);
    const mlStatus = (mlStatusRes.body as ApiEnvelope<{
      model: { treeCount: number; maxDepth: number; validation: { maeSec: number } };
      observationCount: number;
      peakVsMiddaySample: { segmentId: string; peak0815Sec: number; midday1400Sec: number };
    }>).data;
    expect(mlStatus.model.treeCount).toBe(10);
    expect(mlStatus.model.maxDepth).toBe(4);
    expect(mlStatus.observationCount).toBeGreaterThan(2000);
    expect(mlStatus.peakVsMiddaySample.peak0815Sec).toBeGreaterThan(
      mlStatus.peakVsMiddaySample.midday1400Sec,
    );

    const encodedSeg = encodeURIComponent(mlStatus.peakVsMiddaySample.segmentId);
    const heatmapRes = await request(app.getHttpServer())
      .get(`/ml/heatmap/${encodedSeg}`)
      .expect(200);
    expect((heatmapRes.body as ApiEnvelope<{ slots24h: unknown[] }>).data.slots24h).toHaveLength(24);

    const routeEtaRes = await request(app.getHttpServer())
      .get('/ml/predict-route-eta?routeCode=56&direction=outbound&departureSlot=33&crowdLevel=high')
      .expect(200);
    const routeEta = (routeEtaRes.body as ApiEnvelope<{
      routeCode: string;
      totalEtaSeconds: number;
      stops: unknown[];
    }>).data;
    expect(routeEta.routeCode).toBe('AB056');
    expect(routeEta.totalEtaSeconds).toBeGreaterThan(600);
    expect(routeEta.stops.length).toBeGreaterThan(10);

    await request(app.getHttpServer())
      .post('/ml/retrain')
      .set('Authorization', `Bearer ${passengerToken}`)
      .expect(403);

    const retrainRes = await request(app.getHttpServer())
      .post('/ml/retrain')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect((retrainRes.body as ApiEnvelope<{ history: unknown[] }>).data.history.length).toBeGreaterThanOrEqual(2);

    const replayRes = await request(app.getHttpServer())
      .post('/ml/replay-week')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect((replayRes.body as ApiEnvelope<{ observationCount: number }>).data.observationCount).toBeGreaterThan(
      mlStatus.observationCount,
    );
  });

  it('ingests chronological driver telemetry batches via POST /api/telemetry/batch with RBAC protection', async () => {
    await request(app.getHttpServer())
      .post('/api/telemetry/batch')
      .send({
        pings: [
          {
            bus_number: 'AB056',
            plate_number: 'AA-56001',
            lat: 9.0345,
            lon: 38.7625,
            recorded_at: new Date().toISOString(),
          },
        ],
      })
      .expect(401);

    await request(app.getHttpServer())
      .post('/api/telemetry/batch')
      .set('Authorization', `Bearer ${passengerToken}`)
      .send({
        pings: [
          {
            bus_number: 'AB056',
            plate_number: 'AA-56001',
            lat: 9.0345,
            lon: 38.7625,
            recorded_at: new Date().toISOString(),
          },
        ],
      })
      .expect(403);

    const t0 = Date.now() - 8000;
    const batchRes = await request(app.getHttpServer())
      .post('/api/telemetry/batch')
      .set('Authorization', `Bearer ${driverToken}`)
      .send({
        pings: [
          {
            trip_id: 'trip_e2e_batch_1',
            busId: bus56Id,
            bus_number: 'AB056',
            plate_number: 'AA-56001',
            lat: 9.0345,
            lon: 38.7625,
            speed_kmh: 24,
            heading: 180,
            accuracy_m: 8,
            crowd_level: 'medium',
            battery_pct: 80,
            recorded_at: new Date(t0).toISOString(),
          },
          {
            trip_id: 'trip_e2e_batch_1',
            busId: bus56Id,
            bus_number: 'AB056',
            plate_number: 'AA-56001',
            lat: 9.0338,
            lon: 38.7624,
            speed_kmh: 26,
            heading: 180,
            accuracy_m: 7,
            crowd_level: 'full',
            battery_pct: 79,
            recorded_at: new Date(t0 + 4000).toISOString(),
          },
        ],
      })
      .expect(200);

    const payload = (
      batchRes.body as ApiEnvelope<{
        acceptedCount: number;
        totalCount: number;
        latestPosition: { isSimulated: boolean; crowdLevel?: string } | null;
      }>
    ).data;
    expect(payload.totalCount).toBe(2);
    expect(payload.acceptedCount).toBeGreaterThanOrEqual(1);
    expect(payload.latestPosition?.isSimulated).toBe(false);

    // Unassigned driver cannot omit busId and silently hijack fleet[0]
    await request(app.getHttpServer())
      .post('/auth/register')
      .send({
        name: 'Unassigned Batch Driver',
        email: 'unassigned-batch@velocitytrack.et',
        password: 'Password123!',
        role: 'driver',
      })
      .expect(201);
    const unassignedLogin = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'unassigned-batch@velocitytrack.et', password: 'Password123!' })
      .expect(200);
    const unassignedToken = (unassignedLogin.body as ApiEnvelope<{ accessToken: string }>).data
      .accessToken;

    await request(app.getHttpServer())
      .post('/api/telemetry/batch')
      .set('Authorization', `Bearer ${unassignedToken}`)
      .send({
        pings: [
          {
            bus_number: 'AB056',
            lat: 9.0345,
            lon: 38.7625,
            recorded_at: new Date().toISOString(),
          },
        ],
      })
      .expect(403);

    // 4-point chronological backfill batch on AA-56002 feeds ML geofence observations (mlObsDelta > 0)
    const busList56 = await request(app.getHttpServer()).get('/buses?routeCode=56').expect(200);
    const bus56002 = (
      busList56.body as ApiEnvelope<Array<{ id: string; plateNumber: string }>>
    ).data.find((b) => b.plateNumber === 'AA-56002');
    expect(bus56002).toBeDefined();

    const route56Res = await request(app.getHttpServer()).get('/routes/AB056').expect(200);
    const route56Stops = (
      route56Res.body as ApiEnvelope<{
        stops: Array<{ lat: number; lng: number }>;
      }>
    ).data.stops;
    const stop0 = route56Stops[0];
    const stop1 = route56Stops[1];
    const stop2 = route56Stops[2];
    const mid01 = { lat: (stop0.lat + stop1.lat) / 2, lng: (stop0.lng + stop1.lng) / 2 };

    const beforeMl = (
      (await request(app.getHttpServer()).get('/ml/status').expect(200))
        .body as ApiEnvelope<{ observationCount: number }>
    ).data.observationCount;

    const bt = Date.now() - 180_000;
    const backfillRes = await request(app.getHttpServer())
      .post('/api/telemetry/batch')
      .set('Authorization', `Bearer ${driverToken}`)
      .send({
        pings: [
          {
            trip_id: 'trip_e2e_backfill_ml',
            busId: bus56002?.id,
            bus_number: 'AB056',
            plate_number: 'AA-56002',
            lat: stop0.lat,
            lon: stop0.lng,
            speed_kmh: 4,
            heading: 180,
            accuracy_m: 8,
            crowd_level: 'medium',
            recorded_at: new Date(bt).toISOString(),
          },
          {
            trip_id: 'trip_e2e_backfill_ml',
            busId: bus56002?.id,
            bus_number: 'AB056',
            plate_number: 'AA-56002',
            lat: mid01.lat,
            lon: mid01.lng,
            speed_kmh: 28,
            heading: 180,
            accuracy_m: 8,
            crowd_level: 'medium',
            recorded_at: new Date(bt + 25_000).toISOString(),
          },
          {
            trip_id: 'trip_e2e_backfill_ml',
            busId: bus56002?.id,
            bus_number: 'AB056',
            plate_number: 'AA-56002',
            lat: stop1.lat,
            lon: stop1.lng,
            speed_kmh: 18,
            heading: 180,
            accuracy_m: 8,
            crowd_level: 'medium',
            recorded_at: new Date(bt + 95_000).toISOString(),
          },
          {
            trip_id: 'trip_e2e_backfill_ml',
            busId: bus56002?.id,
            bus_number: 'AB056',
            plate_number: 'AA-56002',
            lat: stop2.lat,
            lon: stop2.lng,
            speed_kmh: 15,
            heading: 180,
            accuracy_m: 8,
            crowd_level: 'full',
            recorded_at: new Date(bt + 170_000).toISOString(),
          },
        ],
      })
      .expect(200);

    const backfillPayload = (
      backfillRes.body as ApiEnvelope<{
        acceptedCount: number;
        totalCount: number;
        latestPosition: { lat: number; lng: number } | null;
      }>
    ).data;
    expect(backfillPayload.acceptedCount).toBe(4);
    expect(backfillPayload.latestPosition).not.toBeNull();

    const afterMl = (
      (await request(app.getHttpServer()).get('/ml/status').expect(200))
        .body as ApiEnvelope<{ observationCount: number }>
    ).data.observationCount;
    expect(afterMl).toBeGreaterThan(beforeMl);
  });
});
