import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class BleChallengeDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  busId: string;
}

export class BlePairDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  busId: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  challengeId: string;

  @ApiProperty({ example: 'VT-BLE-5601' })
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  beaconId: string;

  @ApiProperty({ example: -64 })
  @IsNumber()
  @Min(-120)
  @Max(0)
  rssi: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(256)
  signature?: string;
}
