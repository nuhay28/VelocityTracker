import { Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Role } from '../common/enums/role.enum.js';
import { PublicUser, User } from './user.interface.js';

@Injectable()
export class UsersService {
  private readonly users = new Map<string, User>();

  create(data: { name: string; email: string; passwordHash: string; role: Role }): User {
    const user: User = { id: randomUUID(), createdAt: new Date(), ...data };
    this.users.set(user.id, user);
    return user;
  }

  findByEmail(email: string): User | undefined {
    const normalized = email.toLowerCase();
    return [...this.users.values()].find((u) => u.email === normalized);
  }

  findById(id: string): User | undefined {
    return this.users.get(id);
  }

  findAll(): User[] {
    return [...this.users.values()];
  }

  toPublic(user: User): PublicUser {
    const { passwordHash: _omit, ...rest } = user;
    return rest;
  }
}