import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'crypto';
import type { Request } from 'express';

const TIMESTAMP_WINDOW_MS = 300_000; // +-5 minutes
const REPLAY_CACHE_MAX = 2000;

function safeHexEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a.toLowerCase());
  const bufB = Buffer.from(b.toLowerCase());
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function parseTimestampMs(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const num = Number(trimmed);
    if (!Number.isFinite(num)) return null;
    // 10-digit epoch seconds vs 13-digit epoch milliseconds
    return trimmed.length <= 10 ? num * 1000 : num;
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

@Injectable()
export class HardwareAuthGuard implements CanActivate {
  private readonly seenSignatures = new Map<string, number>();

  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    const rawSig = req.headers['x-device-signature'];
    const rawTs = req.headers['x-device-timestamp'];
    const sig = typeof rawSig === 'string' ? rawSig.trim() : '';

    if (!sig) {
      throw new UnauthorizedException('Missing X-Device-Signature header');
    }

    const secret = this.config.get<string>('DEVICE_INGEST_SECRET')?.trim() ?? '';
    const nodeEnv = this.config.get<string>('NODE_ENV');
    const allowInsecureDev =
      this.config.get<string>('ALLOW_INSECURE_HARDWARE_DEV') === 'true' &&
      nodeEnv !== 'production';

    if (!secret) {
      if (allowInsecureDev) {
        return true;
      }
      throw new UnauthorizedException('DEVICE_INGEST_SECRET is not configured');
    }

    const body = req.body as Record<string, unknown> | undefined;
    const bodyTs =
      typeof body?.deviceTimestamp === 'string' || typeof body?.deviceTimestamp === 'number'
        ? String(body.deviceTimestamp)
        : '';
    const tsRaw = typeof rawTs === 'string' && rawTs.trim() ? rawTs.trim() : bodyTs.trim();

    if (!tsRaw) {
      throw new UnauthorizedException('Missing X-Device-Timestamp header');
    }

    const tsMs = parseTimestampMs(tsRaw);
    const nowMs = Date.now();
    if (tsMs === null || Math.abs(nowMs - tsMs) > TIMESTAMP_WINDOW_MS) {
      throw new UnauthorizedException('Hardware timestamp outside allowed +/-300s window');
    }

    const deviceId = typeof body?.hardwareDeviceId === 'string' ? body.hardwareDeviceId : '';
    const lat = typeof body?.lat === 'number' || typeof body?.lat === 'string' ? String(body.lat) : '';
    const lng = typeof body?.lng === 'number' || typeof body?.lng === 'string' ? String(body.lng) : '';

    const expected = createHmac('sha256', secret)
      .update(`${deviceId}:${tsRaw}:${lat}:${lng}`)
      .digest('hex');

    if (!safeHexEquals(sig, expected)) {
      throw new UnauthorizedException('Invalid hardware device signature');
    }

    this.pruneReplayCache(nowMs);
    const replayKey = `${deviceId}:${sig.toLowerCase()}`;
    const existingExp = this.seenSignatures.get(replayKey);
    if (existingExp && existingExp > nowMs) {
      throw new UnauthorizedException('Replayed hardware device signature');
    }
    this.seenSignatures.set(replayKey, nowMs + TIMESTAMP_WINDOW_MS);

    return true;
  }

  private pruneReplayCache(nowMs: number): void {
    if (this.seenSignatures.size < 200) return;
    for (const [key, exp] of this.seenSignatures) {
      if (exp <= nowMs) {
        this.seenSignatures.delete(key);
      }
    }
    while (this.seenSignatures.size >= REPLAY_CACHE_MAX) {
      const oldestKey = this.seenSignatures.keys().next().value;
      if (oldestKey === undefined) break;
      this.seenSignatures.delete(oldestKey);
    }
  }
}
