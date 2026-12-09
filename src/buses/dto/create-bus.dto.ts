import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

export class CreateBusDto {
  @ApiProperty({ example: 'AA-12345' })
  @IsString() @MinLength(3) @MaxLength(20)
  plateNumber: string;

  @ApiProperty({ description: 'ID of an existing route' })
  @IsUUID()
  routeId: string;

  @ApiPropertyOptional({ enum: ['outbound', 'inbound'], default: 'outbound' })
  @IsOptional() @IsIn(['outbound', 'inbound'])
  direction?: 'outbound' | 'inbound';
}