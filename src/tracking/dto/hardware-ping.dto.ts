import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsISO8601,
  IsLatitude,
  IsLongitude,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class HardwarePingDto {
  @ApiProperty({ example: 'VT-HW-5601' })
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  hardwareDeviceId: string;

  @ApiProperty({ example: 9.0105 })
  @IsLatitude()
  lat: number;

  @ApiProperty({ example: 38.7615 })
  @IsLongitude()
  lng: number;

  @ApiPropertyOptional({ example: 6.4 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(50)
  speedMps?: number;

  @ApiPropertyOptional({ example: 175 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(360)
  headingDeg?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsISO8601()
  deviceTimestamp?: string;
}
