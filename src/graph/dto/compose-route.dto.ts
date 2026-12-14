import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMinSize,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class ComposeRouteDto {
  @ApiProperty({ example: 'VT-101' })
  @IsString()
  @MinLength(1)
  @MaxLength(20)
  code: string;

  @ApiProperty({ example: 'Shiro Meda - Meskel - Bole Express' })
  @IsString()
  @MinLength(3)
  @MaxLength(150)
  name: string;

  @ApiProperty({
    type: [String],
    example: ['stop_shero_meda_2', 'stop_6_kilo_1', 'stop_arat_kilo_6', 'stop_estifanos_2'],
    description: 'Ordered canonical stop IDs (>= 2)',
  })
  @IsArray()
  @ArrayMinSize(2)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  orderedStopIds: string[];

  @ApiPropertyOptional({ example: 'VelocityTrack' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  operator?: string;

  @ApiPropertyOptional({ example: 12, minimum: 2, maximum: 120 })
  @IsOptional()
  @IsInt()
  @Min(2)
  @Max(120)
  headwayMinutes?: number;

  @ApiPropertyOptional({ example: '#059669' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  color?: string;
}
