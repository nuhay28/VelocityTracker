import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { Role } from '../common/enums/role.enum.js';
import { UsersService } from '../users/users.service.js';
import { LoginDto } from './dto/login.dto.js';
import { RegisterDto } from './dto/register.dto.js';

interface DemoAccountSpec {
  name: string;
  email: string;
  role: Role;
}

const DEMO_CREW_ACCOUNTS: readonly DemoAccountSpec[] = [
  { name: 'Abebe Kebede (Driver 56)', email: 'driver56@velocitytrack.et', role: Role.Driver },
  { name: 'Tigist Alemu (Ticketer 56)', email: 'ticketer56@velocitytrack.et', role: Role.Ticketer },
  { name: 'Dawit Mekonnen (Rider)', email: 'rider@velocitytrack.et', role: Role.Passenger },
  { name: 'Yohannes Tadesse (Driver 1)', email: 'driver1@velocitytrack.et', role: Role.Driver },
  { name: 'Selamawit Bekele (Ticketer 1)', email: 'ticketer1@velocitytrack.et', role: Role.Ticketer },
];

@Injectable()
export class AuthService implements OnModuleInit {
  private readonly logger = new Logger(AuthService.name);
  private seedPromise?: Promise<void>;

  constructor(
    private readonly users: UsersService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  async onModuleInit() {
    await this.seedInitialUsers();
  }

  /** Idempotent startup seeding for admin and optional demo crew accounts. */
  async seedInitialUsers(): Promise<void> {
    if (!this.seedPromise) {
      this.seedPromise = this.performSeed();
    }
    await this.seedPromise;
  }

  private async performSeed(): Promise<void> {
    const adminEmail = this.config.get<string>('ADMIN_EMAIL');
    const adminPassword = this.config.get<string>('ADMIN_PASSWORD');
    if (adminEmail && adminPassword && !this.users.findByEmail(adminEmail)) {
      this.users.create({
        name: 'Admin',
        email: adminEmail.toLowerCase(),
        passwordHash: await bcrypt.hash(adminPassword, 10),
        role: Role.Admin,
      });
      this.logger.log('Seeded admin account');
    }

    const seedCrewFlag = this.config.get<string>('SEED_DEMO_CREW');
    const nodeEnv = this.config.get<string>('NODE_ENV');
    const shouldSeedDemoCrew =
      seedCrewFlag === 'true' || (nodeEnv !== 'production' && seedCrewFlag !== 'false');
    if (!shouldSeedDemoCrew) return;

    const demoPassword = this.config.get<string>('DEMO_USER_PASSWORD') || 'VelocityDemo123!';
    const toSeed = DEMO_CREW_ACCOUNTS.filter((spec) => !this.users.findByEmail(spec.email));
    if (toSeed.length === 0) return;

    const hashes = await Promise.all(toSeed.map(() => bcrypt.hash(demoPassword, 10)));
    toSeed.forEach((spec, idx) => {
      this.users.create({
        name: spec.name,
        email: spec.email.toLowerCase(),
        passwordHash: hashes[idx],
        role: spec.role,
      });
    });
    this.logger.log(`Seeded ${toSeed.length} demo crew/rider accounts`);
  }

  async register(dto: RegisterDto) {
    if (dto.role === Role.Admin) {
      throw new ForbiddenException('Cannot self-register with admin role');
    }
    const isProd = this.config.get<string>('NODE_ENV') === 'production';
    const crewSelfReg = this.config.get<string>('ALLOW_SELF_REGISTER_CREW');
    const blockCrew = (isProd && crewSelfReg !== 'true') || crewSelfReg === 'false';
    if ((dto.role === Role.Driver || dto.role === Role.Ticketer) && blockCrew) {
      throw new ForbiddenException('Crew accounts must be provisioned by an administrator');
    }
    const email = dto.email.toLowerCase();
    if (this.users.findByEmail(email)) {
      throw new ConflictException('Email already registered');
    }
    const user = this.users.create({
      name: dto.name,
      email,
      passwordHash: await bcrypt.hash(dto.password, 10),
      role: dto.role ?? Role.Passenger,
    });
    return this.users.toPublic(user);
  }

  async login(dto: LoginDto) {
    const user = this.users.findByEmail(dto.email);
    const valid = user ? await bcrypt.compare(dto.password, user.passwordHash) : false;
    if (!user || !valid) {
      // same message for both cases, so attackers can't tell which emails exist
      throw new UnauthorizedException('Invalid email or password');
    }
    const accessToken = await this.jwt.signAsync({ sub: user.id, role: user.role });
    return { accessToken, user: this.users.toPublic(user) };
  }
}
