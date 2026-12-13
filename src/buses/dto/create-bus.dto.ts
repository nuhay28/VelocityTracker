import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class CreateBusDto {
  @ApiProperty({ example: 'AA-12345' })
  @IsString()
  @MinLength(3)
  @MaxLength(20)
  plateNumber: string;

  @ApiProperty({
    example: 'anbessa_ab056',
    description: 'Route ID (UUID or dataset ID) or route code (e.g. 56, AB056)',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  routeId: string;

  @ApiPropertyOptional({ enum: ['outbound', 'inbound'], default: 'outbound' })
  @IsOptional()
  @IsIn(['outbound', 'inbound'])
  direction?: 'outbound' | 'inbound';

  @ApiPropertyOptional({ example: 'VT-HW-9001', nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  hardwareDeviceId?: string | null;

  @ApiPropertyOptional({ example: 'VT-BLE-9001', nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  bleBeaconId?: string | null;
}
