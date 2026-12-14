import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Optional,
  StreamableFile,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomUUID, timingSafeEqual } from 'crypto';
import { createReadStream, existsSync } from 'fs';
import { mkdir, unlink, writeFile } from 'fs/promises';
import { join } from 'path';
import sharp from 'sharp';
import type { UploadedImageFile } from './uploaded-file.interface.js';

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const SAFE_NAME = /^(?:rpt-)?[0-9a-f-]{36}\.webp$/; // only names we generated ourselves
const REPORT_PREFIX = 'rpt-';

export interface ImageSize {
  width: number;
  height: number;
}

@Injectable()
export class UploadsService implements OnModuleInit {
  private readonly logger = new Logger(UploadsService.name);
  private readonly dir = join(process.cwd(), 'uploads');

  constructor(@Optional() private readonly config?: ConfigService) {}

  async onModuleInit() {
    await mkdir(this.dir, { recursive: true });
  }

  async saveImage(
    file: UploadedImageFile | undefined,
    size: ImageSize,
    options?: { prefix?: 'rpt-' | '' },
  ): Promise<string> {
    if (!file?.buffer) {
      throw new BadRequestException('A file is required (field name: file)');
    }

    // Check the real type from the file's first bytes. The extension and the
    // mimetype sent by the client can both be faked.
    const { fileTypeFromBuffer } = await import('file-type');
    const detected = await fileTypeFromBuffer(file.buffer);
    if (!detected || !ALLOWED_TYPES.includes(detected.mime)) {
      throw new BadRequestException('Only JPEG, PNG or WebP images are allowed');
    }

    let output: Buffer;
    try {
      output = await sharp(file.buffer, { limitInputPixels: 24_000_000 }) // blocks decompression bombs
        .rotate() // fix phone-photo orientation
        .resize(size.width, size.height, { fit: 'cover' })
        .webp({ quality: 80 })
        .toBuffer();
    } catch {
      throw new BadRequestException('The image is corrupt or cannot be processed');
    }

    const prefix = options?.prefix === REPORT_PREFIX ? REPORT_PREFIX : '';
    const filename = `${prefix}${randomUUID()}.webp`;
    await writeFile(join(this.dir, filename), output);
    return filename;
  }

  private getSigningSecret(): string {
    return (
      this.config?.get<string>('UPLOAD_SIGNING_SECRET')?.trim() ||
      this.config?.get<string>('JWT_SECRET')?.trim() ||
      process.env.UPLOAD_SIGNING_SECRET?.trim() ||
      process.env.JWT_SECRET?.trim() ||
      'velocitytrack-dev-upload-signing-secret'
    );
  }

  signFilename(filename: string, ttlSeconds = 3600): string {
    const exp = Date.now() + ttlSeconds * 1000;
    const sig = createHmac('sha256', this.getSigningSecret())
      .update(`${filename}:${exp}`)
      .digest('hex');
    return `/uploads/${filename}?exp=${exp}&sig=${sig}`;
  }

  verifySignedAccess(filename: string, exp?: string, sig?: string): void {
    if (!exp || !sig) {
      throw new ForbiddenException('Signed media URL required');
    }
    const expMs = Number(exp);
    if (!Number.isFinite(expMs) || Date.now() > expMs) {
      throw new ForbiddenException('Signed media URL expired');
    }
    const expected = createHmac('sha256', this.getSigningSecret())
      .update(`${filename}:${exp}`)
      .digest('hex');
    const a = Buffer.from(sig.toLowerCase());
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new ForbiddenException('Invalid media URL signature');
    }
  }

  stream(filename: string): StreamableFile {
    const path = join(this.dir, filename);
    if (!SAFE_NAME.test(filename) || !existsSync(path)) {
      throw new NotFoundException('File not found');
    }
    return new StreamableFile(createReadStream(path), { type: 'image/webp' });
  }

  async remove(filename: string | null): Promise<void> {
    if (!filename || !SAFE_NAME.test(filename)) return;
    try {
      await unlink(join(this.dir, filename));
    } catch {
      this.logger.warn(`Could not delete ${filename}`);
    }
  }
}
