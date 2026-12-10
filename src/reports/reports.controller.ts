import {
  Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { Role } from '../common/enums/role.enum.js';
import type { JwtPayload } from '../common/interfaces/authenticated-request.interface.js';
import type { UploadedImageFile } from '../uploads/uploaded-file.interface.js';
import { MAX_UPLOAD_BYTES } from '../uploads/uploads.service.js';
import { CreateReportDto } from './dto/create-report.dto.js';
import { UpdateReportStatusDto } from './dto/update-report-status.dto.js';
import { ReportsService } from './reports.service.js';

@ApiTags('reports')
@ApiBearerAuth()
@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['busId', 'type', 'description'],
      properties: {
        busId: { type: 'string', format: 'uuid' },
        type: { type: 'string', enum: ['breakdown', 'overcrowded', 'delay', 'other'] },
        description: { type: 'string' },
        file: { type: 'string', format: 'binary', description: 'Optional photo' },
      },
    },
  })
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } }))
  @Post()
  create(
    @CurrentUser() current: JwtPayload,
    @Body() dto: CreateReportDto,
    @UploadedFile() file: UploadedImageFile | undefined,
  ) {
    return this.reports.create(current.sub, dto, file);
  }

  @Get('mine')
  mine(@CurrentUser() current: JwtPayload) {
    return this.reports.findMine(current.sub);
  }

  @Roles(Role.Admin)
  @Get()
  findAll() {
    return this.reports.findAll();
  }

  @Roles(Role.Admin)
  @Patch(':id/status')
  updateStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateReportStatusDto,
  ) {
    return this.reports.updateStatus(id, dto.status);
  }
}
