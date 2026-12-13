import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

export class TelemetryDevicesDto {
  @ApiPropertyOptional({ example: 'VT-HW-5601', nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  hardwareDeviceId?: string | null;

  @ApiPropertyOptional({ example: 'VT-BLE-5601', nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  bleBeaconId?: string | null;
}
