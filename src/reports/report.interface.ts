export type ReportType = 'breakdown' | 'overcrowded' | 'delay' | 'other';
export type ReportStatus = 'open' | 'resolved';

export interface Report {
  id: string;
  busId: string;
  reporterId: string;
  type: ReportType;
  description: string;
  photoFilename: string | null;
  status: ReportStatus;
  createdAt: Date;
}

export type PublicReport = Omit<Report, 'photoFilename'> & { photoUrl: string | null };
