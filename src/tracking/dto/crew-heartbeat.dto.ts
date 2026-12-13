import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsNumber, IsOptional, IsUUID, Max, Min } from 'class-validator';
import type { SignalQuality } from '../telemetry.interface.js';

export class CrewHeartbeatDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  busId: string;

  @ApiProperty({ example: true })
  @IsBoolean()
  armed: boolean;

  @ApiPropertyOptional({ example: 85 })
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
}
