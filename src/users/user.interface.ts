import { Role } from '../common/enums/role.enum.js';

export interface User {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  role: Role;
  avatarFilename: string | null;
  createdAt: Date;
}

export type PublicUser = Omit<User, 'passwordHash' | 'avatarFilename'> & {
  avatarUrl: string | null;
};