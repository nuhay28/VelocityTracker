import { Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Role } from '../common/enums/role.enum.js';
import type { UploadedImageFile } from '../uploads/uploaded-file.interface.js';
import { UploadsService } from '../uploads/uploads.service.js';
import { PublicUser, User } from './user.interface.js';

@Injectable()
export class UsersService {
  private readonly users = new Map<string, User>();

  constructor(private readonly uploads: UploadsService) {}

  create(data: { name: string; email: string; passwordHash: string; role: Role }): User {
    const user: User = { id: randomUUID(), createdAt: new Date(), avatarFilename: null, ...data };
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

  findAll(role?: Role): User[] {
    const list = [...this.users.values()];
    return role ? list.filter((u) => u.role === role) : list;
  }

  async updateAvatar(userId: string, file: UploadedImageFile | undefined): Promise<PublicUser> {
    const user = this.findById(userId);
    if (!user) throw new NotFoundException('User not found');

    const filename = await this.uploads.saveImage(file, { width: 256, height: 256 });
    const previous = user.avatarFilename;
    user.avatarFilename = filename;
    await this.uploads.remove(previous); // don't leave old photos behind
    return this.toPublic(user);
  }

  toPublic(user: User): PublicUser {
    const { passwordHash: _hash, avatarFilename, ...rest } = user;
    return { ...rest, avatarUrl: avatarFilename ? `/uploads/${avatarFilename}` : null };
  }
}
