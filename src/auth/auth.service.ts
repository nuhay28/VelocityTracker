import {
  ConflictException, Injectable, Logger, OnModuleInit, UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { Role } from '../common/enums/role.enum.js';
import { UsersService } from '../users/users.service.js';
import { LoginDto } from './dto/login.dto.js';
import { RegisterDto } from './dto/register.dto.js';

@Injectable()
export class AuthService implements OnModuleInit {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly users: UsersService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  async onModuleInit() {
    const email = this.config.get<string>('ADMIN_EMAIL');
    const password = this.config.get<string>('ADMIN_PASSWORD');
    if (email && password && !this.users.findByEmail(email)) {
      this.users.create({
        name: 'Admin',
        email: email.toLowerCase(),
        passwordHash: await bcrypt.hash(password, 10),
        role: Role.Admin,
      });
      this.logger.log('Seeded admin account');
    }
  }

  async register(dto: RegisterDto) {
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