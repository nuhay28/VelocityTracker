import { Role } from '../common/enums/role.enum.js';

export interface User {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  role: Role;
  createdAt: Date;
}

export type PublicUser = Omit<User, 'passwordHash'>;