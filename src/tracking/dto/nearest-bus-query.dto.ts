import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsLatitude,
  IsLongitude,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

export class NearestBusQueryDto {
  @ApiProperty({ example: '56' })
  @IsString()
  @MinLength(1)
  @MaxLength(20)
  routeCode: string;

  @ApiProperty({ enum: ['outbound', 'inbound'], description: 'Travel direction along the route' })
  @IsIn(['outbound', 'inbound'])
  direction: 'outbound' | 'inbound';

  @ApiPropertyOptional({ example: 9.0105, description: 'Passenger latitude (with lng)' })
  @IsOptional()
  @Type(() => Number)
  @IsLatitude()
  lat?: number;

  @ApiPropertyOptional({ example: 38.7615, description: 'Passenger longitude (with lat)' })
  @IsOptional()
  @Type(() => Number)
  @IsLongitude()
  lng?: number;

  @ApiPropertyOptional({ description: 'Stop ID (dataset stop ID or UUID)' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  stopId?: string;
}
