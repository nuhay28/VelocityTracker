import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsLatitude,
  IsLongitude,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

export class CrewTakeoverDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  busId: string;

  @ApiPropertyOptional({ example: 9.0105 })
  @IsOptional()
  @IsLatitude()
  lat?: number;

  @ApiPropertyOptional({ example: 38.7615 })
  @IsOptional()
  @IsLongitude()
  lng?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  bleConnected?: boolean;

  @ApiPropertyOptional({ example: 'Driver phone battery died' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  reason?: string;
}
