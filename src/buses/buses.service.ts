import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { AuthService } from '../auth/auth.service.js';
import { Role } from '../common/enums/role.enum.js';
import { RoutesService } from '../routes/routes.service.js';
import { UsersService } from '../users/users.service.js';
import { Bus, BusDirection, BusStatus } from './bus.interface.js';
import { CreateBusDto } from './dto/create-bus.dto.js';
import { TelemetryDevicesDto } from './dto/telemetry-devices.dto.js';

const FEATURED_CORRIDORS = [
  'AB001',
  'AB003',
  'AB014',
  'AB022',
  'AB025',
  'AB031',
  'AB042',
  'AB049',
  'AB053',
  'AB061',
  'AB076',
  'AB093',
  'AB110',
  'SH004',
  'SH016',
  'SH027',
  'V-01',
  'V-02',
] as const;

@Injectable()
export class BusesService implements OnModuleInit {
  private readonly logger = new Logger(BusesService.name);
  private readonly buses = new Map<string, Bus>();

  constructor(
    private readonly routes: RoutesService,
    private readonly users: UsersService,
    @Optional() private readonly auth?: AuthService,
  ) {
    this.seedFleet();
  }

  async onModuleInit() {
    if (this.auth) {
      await this.auth.seedInitialUsers();
    }
    this.assignDemoCrew();
  }

  create(dto: CreateBusDto): Bus {
    const route = this.routes.findOne(dto.routeId); // throws 404 if the route doesn't exist
    if (this.findByPlate(dto.plateNumber)) {
      throw new ConflictException('Plate number already registered');
    }
    const hardwareDeviceId = dto.hardwareDeviceId ?? null;
    const bleBeaconId = dto.bleBeaconId ?? null;
    this.assertUniqueDevices(null, hardwareDeviceId, bleBeaconId);

    const bus: Bus = {
      id: randomUUID(),
      plateNumber: dto.plateNumber,
      routeId: route.id,
      routeCode: route.code,
      routeName: route.name,
      direction: dto.direction ?? 'outbound',
      driverId: null,
      ticketerId: null,
      hardwareDeviceId,
      bleBeaconId,
      status: 'inactive',
    };
    this.buses.set(bus.id, bus);
    return bus;
  }

  findAll(routeCode?: string): Bus[] {
    const all = [...this.buses.values()];
    if (!routeCode) return all;
    const resolved = this.routes.findByCode(routeCode);
    const targetCode = resolved?.code ?? routeCode;
    return all.filter((b) => b.routeCode === targetCode || b.routeId === routeCode);
  }

  findAssignedToUser(userId: string, role: Role): Bus[] {
    const all = [...this.buses.values()];
    if (role === Role.Admin) return all;
    return all.filter((b) => b.driverId === userId || b.ticketerId === userId);
  }

  findOne(id: string): Bus {
    const bus = this.buses.get(id);
    if (!bus) throw new NotFoundException('Bus not found');
    return bus;
  }

  findByPlate(plate: string): Bus | undefined {
    const normalized = plate.trim().toUpperCase();
    return [...this.buses.values()].find((b) => b.plateNumber.toUpperCase() === normalized);
  }

  findByHardwareDeviceId(hardwareDeviceId: string): Bus | undefined {
    return [...this.buses.values()].find((b) => b.hardwareDeviceId === hardwareDeviceId);
  }

  setStatus(id: string, status: BusStatus): Bus {
    const bus = this.findOne(id);
    bus.status = status;
    return bus;
  }

  setDirection(id: string, direction: BusDirection): Bus {
    const bus = this.findOne(id);
    bus.direction = direction;
    return bus;
  }

  assignDriver(busId: string, driverId: string | null): Bus {
    const bus = this.findOne(busId);
    if (driverId === null) {
      bus.driverId = null;
      return bus;
    }
    const driver = this.users.findById(driverId);
    if (!driver || driver.role !== Role.Driver) {
      throw new BadRequestException('driverId must belong to a user with the driver role');
    }
    bus.driverId = driver.id;
    return bus;
  }

  assignTicketer(busId: string, ticketerId: string | null): Bus {
    const bus = this.findOne(busId);
    if (ticketerId === null) {
      bus.ticketerId = null;
      return bus;
    }
    const ticketer = this.users.findById(ticketerId);
    if (!ticketer || ticketer.role !== Role.Ticketer) {
      throw new BadRequestException('ticketerId must belong to a user with the ticketer role');
    }
    bus.ticketerId = ticketer.id;
    return bus;
  }

  assignTelemetryDevices(busId: string, dto: TelemetryDevicesDto): Bus {
    const bus = this.findOne(busId);
    const nextHardware =
      dto.hardwareDeviceId !== undefined ? dto.hardwareDeviceId : bus.hardwareDeviceId;
    const nextBle = dto.bleBeaconId !== undefined ? dto.bleBeaconId : bus.bleBeaconId;
    this.assertUniqueDevices(bus.id, nextHardware ?? null, nextBle ?? null);
    bus.hardwareDeviceId = nextHardware ?? null;
    bus.bleBeaconId = nextBle ?? null;
    return bus;
  }

  private assertUniqueDevices(
    excludeBusId: string | null,
    hardwareDeviceId: string | null,
    bleBeaconId: string | null,
  ): void {
    for (const other of this.buses.values()) {
      if (other.id === excludeBusId) continue;
      if (hardwareDeviceId && other.hardwareDeviceId === hardwareDeviceId) {
        throw new ConflictException(`hardwareDeviceId '${hardwareDeviceId}' is already bound to ${other.plateNumber}`);
      }
      if (bleBeaconId && other.bleBeaconId === bleBeaconId) {
        throw new ConflictException(`bleBeaconId '${bleBeaconId}' is already bound to ${other.plateNumber}`);
      }
    }
  }

  private seedFleet(): void {
    const route56 = this.routes.findByCode('56');
    if (route56) {
      for (let i = 1; i <= 6; i++) {
        this.create({
          plateNumber: `AA-5600${i}`,
          routeId: route56.id,
          direction: i <= 3 ? 'outbound' : 'inbound',
          bleBeaconId: `VT-BLE-560${i}`,
          hardwareDeviceId: i <= 2 ? `VT-HW-560${i}` : null,
        });
      }
    }

    for (const code of FEATURED_CORRIDORS) {
      const route = this.routes.findByCode(code);
      if (!route) continue;
      const prefix = route.code.startsWith('SH') ? 'SH' : 'AA';
      const numPad = route.routeNumber.padStart(2, '0');
      for (let i = 1; i <= 2; i++) {
        this.create({
          plateNumber: `${prefix}-${numPad}00${i}`,
          routeId: route.id,
          direction: i === 1 ? 'outbound' : 'inbound',
          bleBeaconId: `VT-BLE-${route.code}-${i}`,
          hardwareDeviceId: code === 'AB001' && i === 1 ? 'VT-HW-0101' : null,
        });
      }
    }
    this.logger.log(`Seeded ${this.buses.size} Addis Ababa fleet buses`);
  }

  private assignDemoCrew(): void {
    const driver56 = this.users.findByEmail('driver56@velocitytrack.et');
    const ticketer56 = this.users.findByEmail('ticketer56@velocitytrack.et');
    const driver1 = this.users.findByEmail('driver1@velocitytrack.et');
    const ticketer1 = this.users.findByEmail('ticketer1@velocitytrack.et');

    for (const plate of ['AA-56001', 'AA-56002']) {
      const bus = this.findByPlate(plate);
      if (!bus) continue;
      if (driver56) bus.driverId = driver56.id;
      if (ticketer56) bus.ticketerId = ticketer56.id;
    }

    const bus1 = this.findByPlate('AA-01001');
    if (bus1) {
      if (driver1) bus1.driverId = driver1.id;
      if (ticketer1) bus1.ticketerId = ticketer1.id;
    }
  }
}
