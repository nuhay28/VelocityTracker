import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { BusesService } from '../../buses/buses.service.js';
import { Role } from '../enums/role.enum.js';
import { ReportsService } from '../../reports/reports.service.js';
import { RoutesService } from '../../routes/routes.service.js';
import { UploadsService } from '../../uploads/uploads.service.js';
import { UsersService } from '../../users/users.service.js';
import { StateStoreService } from './state-store.service.js';

describe('StateStoreService & Signed Report Media Persistence', () => {
  const prevEnabled = process.env.STATE_PERSISTENCE_ENABLED;
  const prevPath = process.env.STATE_PERSISTENCE_PATH;
  const prevSecret = process.env.UPLOAD_SIGNING_SECRET;
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'vt-persist-'));
    process.env.STATE_PERSISTENCE_ENABLED = 'true';
    process.env.STATE_PERSISTENCE_PATH = join(tempDir, 'state.json');
    process.env.UPLOAD_SIGNING_SECRET = 'unit-test-upload-secret';
  });

  afterEach(() => {
    process.env.STATE_PERSISTENCE_ENABLED = prevEnabled;
    process.env.STATE_PERSISTENCE_PATH = prevPath;
    process.env.UPLOAD_SIGNING_SECRET = prevSecret;
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('persists users, composed routes, fleet assignments, and reports across service restarts', async () => {
    const store1 = new StateStoreService();
    const uploads1 = new UploadsService();
    const users1 = new UsersService(uploads1, store1);
    const routes1 = new RoutesService(store1);
    const buses1 = new BusesService(routes1, users1, undefined, store1);
    const reports1 = new ReportsService(buses1, uploads1, store1);

    const createdUser = users1.create({
      name: 'Persist Driver',
      email: 'persist-driver@velocitytrack.et',
      passwordHash: 'hash',
      role: Role.Driver,
    });
    const customRoute = routes1.create({
      code: 'VT-PERSIST-99',
      name: 'Persist Test Line',
      stops: [
        { name: 'Piassa', lat: 9.0347, lng: 38.75 },
        { name: 'Meskel Square', lat: 9.0105, lng: 38.7615 },
      ],
    });
    const bus = buses1.findByPlate('AA-56001')!;
    buses1.assignDriver(bus.id, createdUser.id);

    const pngBuf = await sharp({
      create: { width: 4, height: 4, channels: 3, background: { r: 30, g: 120, b: 220 } },
    })
      .png()
      .toBuffer();

    const report = await reports1.create(
      createdUser.id,
      { busId: bus.id, type: 'delay', description: 'Heavy congestion near Churchill' },
      { buffer: pngBuf, mimetype: 'image/png', size: pngBuf.length, originalname: 'delay.png' },
    );
    expect(report.photoUrl).toMatch(/^\/uploads\/rpt-[0-9a-f-]+\.webp\?exp=\d+&sig=[0-9a-f]{64}$/);

    store1.flushSync();

    // Simulate full process restart reading the exact same JSON file
    const store2 = new StateStoreService();
    const uploads2 = new UploadsService();
    const users2 = new UsersService(uploads2, store2);
    const routes2 = new RoutesService(store2);
    const buses2 = new BusesService(routes2, users2, undefined, store2);
    const reports2 = new ReportsService(buses2, uploads2, store2);

    expect(users2.findByEmail('persist-driver@velocitytrack.et')?.id).toBe(createdUser.id);
    expect(routes2.findByCode('VT-PERSIST-99')?.id).toBe(customRoute.id);
    expect(buses2.findOne(bus.id).driverId).toBe(createdUser.id);
    expect(reports2.findAll()).toHaveLength(1);
    expect(reports2.findAll()[0].id).toBe(report.id);

    // Report media URL signature enforcement
    const urlObj = new URL(`http://localhost${report.photoUrl}`);
    const fname = urlObj.pathname.split('/').pop()!;
    expect(() => uploads2.verifySignedAccess(fname)).toThrow();
    expect(() =>
      uploads2.verifySignedAccess(
        fname,
        urlObj.searchParams.get('exp')!,
        urlObj.searchParams.get('sig')!,
      ),
    ).not.toThrow();

    // Clean up test image from uploads/
    const rawReport = store2.getReports()[0];
    await uploads2.remove(rawReport.photoFilename);
  });
});
