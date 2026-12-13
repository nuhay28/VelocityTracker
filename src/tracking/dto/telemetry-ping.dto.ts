import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsISO8601,
  IsIn,
  IsLatitude,
  IsLongitude,
  IsNumber,
  IsOptional,
  IsUUID,
  Max,
  Min,
} from 'class-validator';
import type { SignalQuality } from '../telemetry.interface.js';

export class TelemetryPingDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  busId: string;

  @ApiProperty({ example: 9.0345 })
  @IsLatitude()
  lat: number;

  @ApiProperty({ example: 38.7625 })
  @IsLongitude()
  lng: number;

  @ApiPropertyOptional({ example: 5.5 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(50)
  speedMps?: number;

  @ApiPropertyOptional({ example: 180 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(360)
  headingDeg?: number;

  @ApiPropertyOptional({ example: 12 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(2000)
  accuracyMeters?: number;

  @ApiPropertyOptional({ example: 78 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  batteryPct?: number;

  @ApiPropertyOptional({ enum: ['good', 'fair', 'poor', 'offline'] })
  @IsOptional()
  @IsIn(['good', 'fair', 'poor', 'offline'])
  signalQuality?: SignalQuality;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  bleConnected?: boolean;

  @ApiPropertyOptional({ example: -62 })
  @IsOptional()
  @IsNumber()
  @Min(-120)
  @Max(0)
  bleRssi?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  backfill?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsISO8601()
  clientTimestamp?: string;

  @ApiPropertyOptional({ enum: ['low', 'medium', 'full'] })
  @IsOptional()
  @IsIn(['low', 'medium', 'full'])
  crowdLevel?: 'low' | 'medium' | 'full';
}
