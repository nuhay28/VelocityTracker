import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Role } from '../common/enums/role.enum.js';
import { RoutesService } from '../routes/routes.service.js';
import { UsersService } from '../users/users.service.js';
import { Bus, BusStatus } from './bus.interface.js';
import { CreateBusDto } from './dto/create-bus.dto.js';

@Injectable()
export class BusesService {
  private readonly buses = new Map<string, Bus>();

  constructor(
    private readonly routes: RoutesService,
    private readonly users: UsersService,
  ) {
    this.seed();
  }

  create(dto: CreateBusDto): Bus {
    this.routes.findOne(dto.routeId); // throws 404 if the route doesn't exist
    if (this.findByPlate(dto.plateNumber)) {
      throw new ConflictException('Plate number already registered');
    }
    const bus: Bus = {
      id: randomUUID(),
      plateNumber: dto.plateNumber,
      routeId: dto.routeId,
      direction: dto.direction ?? 'outbound',
      driverId: null,
      status: 'inactive',
    };
    this.buses.set(bus.id, bus);
    return bus;
  }

  findAll(): Bus[] {
    return [...this.buses.values()];
  }

  findOne(id: string): Bus {
    const bus = this.buses.get(id);
    if (!bus) throw new NotFoundException('Bus not found');
    return bus;
  }

  setStatus(id: string, status: BusStatus): Bus {
    const bus = this.findOne(id);
    bus.status = status;
    return bus;
  }

  assignDriver(busId: string, driverId: string): Bus {
    const bus = this.findOne(busId);
    const driver = this.users.findById(driverId);
    if (!driver || driver.role !== Role.Driver) {
      throw new BadRequestException('driverId must belong to a user with the driver role');
    }
    bus.driverId = driver.id;
    return bus;
  }

  private findByPlate(plate: string): Bus | undefined {
    return [...this.buses.values()].find((b) => b.plateNumber === plate);
  }

  private seed() {
    const route = this.routes.findByCode('56');
    if (!route) return;
    // Several buses share number 56: three going each way (fake plate numbers)
    for (let i = 1; i <= 6; i++) {
      this.create({
        plateNumber: `AA-5600${i}`,
        routeId: route.id,
        direction: i <= 3 ? 'outbound' : 'inbound',
      });
    }
  }
}