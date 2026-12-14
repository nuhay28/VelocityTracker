import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsISO8601,
  IsLatitude,
  IsLongitude,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class TelemetryBatchItemDto {
  @ApiPropertyOptional({ example: 'trip_offline_01' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  trip_id?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  busId?: string;

  @ApiPropertyOptional({ example: 'AB056' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  bus_number?: string;

  @ApiPropertyOptional({ example: 'AA-56001' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  plate_number?: string;

  @ApiProperty({ example: 9.0105 })
  @IsLatitude()
  lat: number;

  @ApiProperty({ example: 38.7615 })
  @IsLongitude()
  lon: number;

  @ApiPropertyOptional({ example: 24.5 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(180)
  speed_kmh?: number;

  @ApiPropertyOptional({ example: 142 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(360)
  heading?: number;

  @ApiPropertyOptional({ example: 12 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(2000)
  accuracy_m?: number;

  @ApiPropertyOptional({ enum: ['low', 'medium', 'full'] })
  @IsOptional()
  @IsIn(['low', 'medium', 'full'])
  crowd_level?: 'low' | 'medium' | 'full';

  @ApiPropertyOptional({ example: 78 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  battery_pct?: number;

  @ApiProperty({ example: '2026-12-14T00:00:00.000Z' })
  @IsISO8601()
  recorded_at: string;
}

export class TelemetryBatchDto {
  @ApiProperty({ type: [TelemetryBatchItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => TelemetryBatchItemDto)
  pings: TelemetryBatchItemDto[];
}
