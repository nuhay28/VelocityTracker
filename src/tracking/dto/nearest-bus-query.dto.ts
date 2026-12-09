import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn, IsLatitude, IsLongitude, IsOptional, IsString, IsUUID, MaxLength, MinLength,
} from 'class-validator';

export class NearestBusQueryDto {
  @ApiProperty({ example: '56' })
  @IsString() @MinLength(1) @MaxLength(20)
  routeCode: string;

  @ApiProperty({ enum: ['outbound', 'inbound'], description: 'outbound = Shiromeda to Saris' })
  @IsIn(['outbound', 'inbound'])
  direction: 'outbound' | 'inbound';

  @ApiPropertyOptional({ example: 9.0105, description: 'Passenger latitude (with lng)' })
  @IsOptional() @Type(() => Number) @IsLatitude()
  lat?: number;

  @ApiPropertyOptional({ example: 38.7615, description: 'Passenger longitude (with lat)' })
  @IsOptional() @Type(() => Number) @IsLongitude()
  lng?: number;

  @ApiPropertyOptional({ description: 'Or pick a stop instead of using GPS' })
  @IsOptional() @IsUUID()
  stopId?: string;
}
