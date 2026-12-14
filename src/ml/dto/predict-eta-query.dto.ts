import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import type { CrowdLevel } from '../ml.interface.js';

export class PredictEtaQueryDto {
  @ApiProperty({ example: '56' })
  @IsString()
  @MinLength(1)
  @MaxLength(20)
  routeCode: string;

  @ApiProperty({ enum: ['outbound', 'inbound'] })
  @IsIn(['outbound', 'inbound'])
  direction: 'outbound' | 'inbound';

  @ApiPropertyOptional({ example: 'stop_shero_meda_2' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  fromStopId?: string;

  @ApiPropertyOptional({
    example: 33,
    minimum: 0,
    maximum: 95,
    description: '15-minute slot of day (0..95, e.g. 33 = 08:15 AM, 56 = 14:00 PM)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(95)
  departureSlot?: number;

  @ApiPropertyOptional({ enum: ['low', 'medium', 'high'], default: 'medium' })
  @IsOptional()
  @IsIn(['low', 'medium', 'high'])
  crowdLevel?: CrowdLevel;
}
