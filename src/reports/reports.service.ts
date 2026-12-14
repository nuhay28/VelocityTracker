import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { BusesService } from '../buses/buses.service.js';
import { StateStoreService } from '../common/persistence/state-store.service.js';
import type { UploadedImageFile } from '../uploads/uploaded-file.interface.js';
import { UploadsService } from '../uploads/uploads.service.js';
import { CreateReportDto } from './dto/create-report.dto.js';
import { PublicReport, Report, ReportStatus } from './report.interface.js';

@Injectable()
export class ReportsService {
  private readonly reports = new Map<string, Report>();

  constructor(
    private readonly buses: BusesService,
    private readonly uploads: UploadsService,
    @Optional() private readonly store?: StateStoreService,
  ) {
    if (this.store?.isEnabled()) {
      for (const report of this.store.getReports()) {
        this.reports.set(report.id, report);
      }
    }
  }

  async create(
    reporterId: string,
    dto: CreateReportDto,
    file: UploadedImageFile | undefined,
  ): Promise<PublicReport> {
    this.buses.findOne(dto.busId); // throws 404 if the bus doesn't exist

    // the photo is optional, but if one is sent it goes through the same checks as avatars
    const photoFilename = file
      ? await this.uploads.saveImage(file, { width: 800, height: 600 }, { prefix: 'rpt-' })
      : null;

    const report: Report = {
      id: randomUUID(),
      busId: dto.busId,
      reporterId, // always taken from the token, never from the request body
      type: dto.type,
      description: dto.description,
      photoFilename,
      status: 'open',
      createdAt: new Date(),
    };
    this.reports.set(report.id, report);
    this.store?.saveReports([...this.reports.values()]);
    return this.toPublic(report);
  }

  findMine(userId: string): PublicReport[] {
    return this.sorted((r) => r.reporterId === userId);
  }

  findAll(): PublicReport[] {
    return this.sorted(() => true);
  }

  updateStatus(id: string, status: ReportStatus): PublicReport {
    const report = this.reports.get(id);
    if (!report) throw new NotFoundException('Report not found');
    report.status = status;
    this.store?.saveReports([...this.reports.values()]);
    return this.toPublic(report);
  }

  private sorted(filter: (r: Report) => boolean): PublicReport[] {
    return [...this.reports.values()]
      .filter(filter)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((r) => this.toPublic(r));
  }

  protected toPublic(report: Report): PublicReport {
    const { photoFilename, ...rest } = report;
    return {
      ...rest,
      photoUrl: photoFilename ? this.uploads.signFilename(photoFilename) : null,
    };
  }
}
