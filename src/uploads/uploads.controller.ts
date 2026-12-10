import { Controller, Get, Param } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '../common/decorators/public.decorator.js';
import { UploadsService } from './uploads.service.js';

@ApiTags('uploads')
@Controller('uploads')
export class UploadsController {
  constructor(private readonly uploads: UploadsService) {}

  @Public() // profile photos are not secret, and this lets the app show them in an <img>
  @Get(':filename')
  serve(@Param('filename') filename: string) {
    return this.uploads.stream(filename);
  }
}
