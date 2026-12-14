import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '../common/decorators/public.decorator.js';
import { UploadsService } from './uploads.service.js';

@ApiTags('uploads')
@Controller('uploads')
export class UploadsController {
  constructor(private readonly uploads: UploadsService) {}

  @Public() // Avatars are public; report evidence (`rpt-*`) strictly requires valid HMAC signature
  @Get(':filename')
  serve(
    @Param('filename') filename: string,
    @Query('exp') exp?: string,
    @Query('sig') sig?: string,
  ) {
    if (filename.startsWith('rpt-')) {
      this.uploads.verifySignedAccess(filename, exp, sig);
    }
    return this.uploads.stream(filename);
  }
}
