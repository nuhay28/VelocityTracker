import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';
import { NearestBusQueryDto } from '../../tracking/dto/nearest-bus-query.dto.js';

// Same fields as the nearest-bus query (route, direction, lat/lng or stopId), plus the question
export class AskDto extends NearestBusQueryDto {
  @ApiProperty({ example: 'When is the next bus to my stop?' })
  @IsString() @MinLength(3) @MaxLength(300)
  question: string;
}
