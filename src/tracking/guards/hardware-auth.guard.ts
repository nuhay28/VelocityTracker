import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'crypto';
import type { Request } from 'express';

function safeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

@Injectable()
export class HardwareAuthGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    const rawSig = req.headers['x-device-signature'];
    const rawToken = req.headers['x-device-token'];
    const sig = typeof rawSig === 'string' ? rawSig.trim() : '';
    const token = typeof rawToken === 'string' ? rawToken.trim() : '';

    if (!sig && !token) {
      throw new UnauthorizedException('Missing X-Device-Signature or X-Device-Token header');
    }

    const secret = this.config.get<string>('DEVICE_INGEST_SECRET')?.trim() ?? '';
    const nodeEnv = this.config.get<string>('NODE_ENV');
    if (!secret) {
      if (nodeEnv === 'production') {
        throw new UnauthorizedException('DEVICE_INGEST_SECRET is not configured');
      }
      return true;
    }

    if (token && safeEquals(token, secret)) {
      return true;
    }

    const body = req.body as Record<string, unknown> | undefined;
    const deviceId = typeof body?.hardwareDeviceId === 'string' ? body.hardwareDeviceId : '';
    const lat = typeof body?.lat === 'number' || typeof body?.lat === 'string' ? String(body.lat) : '';
    const lng = typeof body?.lng === 'number' || typeof body?.lng === 'string' ? String(body.lng) : '';

    const hmacCoords = createHmac('sha256', secret).update(`${deviceId}:${lat}:${lng}`).digest('hex');
    const hmacId = createHmac('sha256', secret).update(deviceId).digest('hex');

    if (
      sig &&
      (safeEquals(sig, secret) || safeEquals(sig.toLowerCase(), hmacCoords) || safeEquals(sig.toLowerCase(), hmacId))
    ) {
      return true;
    }

    throw new UnauthorizedException('Invalid hardware device signature');
  }
}
