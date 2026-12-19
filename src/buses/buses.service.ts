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
import { StateStoreService } from '../common/persistence/state-store.service.js';
import { RoutesService } from '../routes/routes.service.js';
import { UsersService } from '../users/users.service.js';
import { Bus, BusDirection, BusStatus } from './bus.interface.js';
import { CreateBusDto } from './dto/create-bus.dto.js';
import { TelemetryDevicesDto } from './dto/telemetry-devices.dto.js';

// Velocity Express routes that get a simulated demo fleet.
// DEMO DATA: these buses are simulated, not verified operational assignments.
const VELOCITY_ROUTE_CODES = ['V-01', 'V-02', 'V-03', 'V-04', 'V-05'] as const;
const BUSES_PER_ROUTE = 8; // 4 start outbound, 4 start inbound; every bus runs both directions

@Injectable()
export class BusesService implements OnModuleInit {
  private readonly logger = new Logger(BusesService.name);
  private readonly buses = new Map<string, Bus>();
  private hydrating = true;

  constructor(
    private readonly routes: RoutesService,
    private readonly users: UsersService,
    @Optional() private readonly auth?: AuthService,
    @Optional() private readonly store?: StateStoreService,
  ) {
    this.seedFleet();
    this.restorePersistedBuses();
    this.hydrating = false;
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
    this.persistBuses();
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
    this.persistBuses();
    return bus;
  }

  assignDriver(busId: string, driverId: string | null): Bus {
    const bus = this.findOne(busId);
    if (driverId === null) {
      bus.driverId = null;
      this.persistBuses();
      return bus;
    }
    const driver = this.users.findById(driverId);
    if (!driver || driver.role !== Role.Driver) {
      throw new BadRequestException('driverId must belong to a user with the driver role');
    }
    bus.driverId = driver.id;
    this.persistBuses();
    return bus;
  }

  assignTicketer(busId: string, ticketerId: string | null): Bus {
    const bus = this.findOne(busId);
    if (ticketerId === null) {
      bus.ticketerId = null;
      this.persistBuses();
      return bus;
    }
    const ticketer = this.users.findById(ticketerId);
    if (!ticketer || ticketer.role !== Role.Ticketer) {
      throw new BadRequestException('ticketerId must belong to a user with the ticketer role');
    }
    bus.ticketerId = ticketer.id;
    this.persistBuses();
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
    this.persistBuses();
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
    let vehicleNo = 1;
    for (const code of VELOCITY_ROUTE_CODES) {
      const route = this.routes.findByCode(code);
      if (!route) continue;
      for (let i = 0; i < BUSES_PER_ROUTE; i++) {
        const vehicleId = `VE-${String(vehicleNo).padStart(3, '0')}`;
        this.create({
          plateNumber: vehicleId,
          routeId: route.id,
          direction: i % 2 === 0 ? 'outbound' : 'inbound',
          bleBeaconId: `VT-BLE-${vehicleId}`,
          hardwareDeviceId: vehicleNo === 1 ? 'VT-HW-0101' : null,
        });
        vehicleNo += 1;
      }
    }
    this.logger.log(`Seeded ${this.buses.size} simulated Velocity Express buses`);
  }

  private restorePersistedBuses(): void {
    if (!this.store?.isEnabled()) return;
    const saved = this.store.getBuses();
    if (saved.length === 0) return;

    for (const persisted of saved) {
      const existing = this.findByPlate(persisted.plateNumber);
      if (existing) {
        if (existing.id !== persisted.id) {
          this.buses.delete(existing.id);
        }
        this.buses.set(persisted.id, {
          ...existing,
          ...persisted,
          status: 'inactive',
        });
      } else {
        try {
          this.routes.findOne(persisted.routeId);
          this.buses.set(persisted.id, { ...persisted, status: 'inactive' });
        } catch {
          // Ignore orphaned custom bus if custom route wasn't restored
        }
      }
    }
  }

  private persistBuses(): void {
    if (this.hydrating) return;
    this.store?.saveBuses([...this.buses.values()]);
  }

  private assignDemoCrew(): void {
    const driver56 = this.users.findByEmail('driver56@velocitytrack.et');
    const ticketer56 = this.users.findByEmail('ticketer56@velocitytrack.et');
    const driver1 = this.users.findByEmail('driver1@velocitytrack.et');
    const ticketer1 = this.users.findByEmail('ticketer1@velocitytrack.et');

    let changed = false;
    for (const plate of ['VE-001', 'VE-002']) {
      const bus = this.findByPlate(plate);
      if (!bus) continue;
      if (!bus.driverId && driver56) {
        bus.driverId = driver56.id;
        changed = true;
      }
      if (!bus.ticketerId && ticketer56) {
        bus.ticketerId = ticketer56.id;
        changed = true;
      }
    }

    const bus1 = this.findByPlate('VE-009');
    if (bus1) {
      if (!bus1.driverId && driver1) {
        bus1.driverId = driver1.id;
        changed = true;
      }
      if (!bus1.ticketerId && ticketer1) {
        bus1.ticketerId = ticketer1.id;
        changed = true;
      }
    }
    if (changed) {
      this.store?.saveBuses([...this.buses.values()]);
    }
  }
}
