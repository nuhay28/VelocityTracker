import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsLatitude,
  IsLongitude,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class TripPlanQueryDto {
  @ApiPropertyOptional({ example: 9.0347 })
  @IsOptional()
  @Type(() => Number)
  @IsLatitude()
  fromLat?: number;

  @ApiPropertyOptional({ example: 38.75 })
  @IsOptional()
  @Type(() => Number)
  @IsLongitude()
  fromLng?: number;

  @ApiPropertyOptional({ example: 'stop_piazza_arada_8' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  fromStopId?: string;

  @ApiPropertyOptional({ example: 9.02032 })
  @IsOptional()
  @Type(() => Number)
  @IsLatitude()
  toLat?: number;

  @ApiPropertyOptional({ example: 38.80267 })
  @IsOptional()
  @Type(() => Number)
  @IsLongitude()
  toLng?: number;

  @ApiPropertyOptional({ example: 'stop_megenagna_terminal_1' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  toStopId?: string;

  @ApiPropertyOptional({ default: 1, minimum: 0, maximum: 2 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(2)
  maxTransfers?: number = 1;

  @ApiPropertyOptional({ default: 800, minimum: 100, maximum: 2000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(100)
  @Max(2000)
  maxWalkMeters?: number = 800;
}
