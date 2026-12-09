import { Request } from 'express';
import { Role } from '../enums/role.enum.js';

export interface JwtPayload {
  sub: string;
  role: Role;
}

export interface AuthenticatedRequest extends Request {
  user?: JwtPayload;
}