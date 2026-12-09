import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize, IsArray, IsLatitude, IsLongitude, IsString,
  MaxLength, MinLength, ValidateNested,
} from 'class-validator';

export class StopDto {
  @ApiProperty({ example: 'Piassa' })
  @IsString() @MinLength(2) @MaxLength(100)
  name: string;

  @ApiProperty({ example: 9.035 })
  @IsLatitude()
  lat: number;

  @ApiProperty({ example: 38.75 })
  @IsLongitude()
  lng: number;
}

export class CreateRouteDto {
  @ApiProperty({ example: 'R2' })
  @IsString() @MinLength(1) @MaxLength(20)
  code: string;

  @ApiProperty({ example: 'Piassa - Megenagna' })
  @IsString() @MinLength(3) @MaxLength(150)
  name: string;

  @ApiProperty({ type: [StopDto], description: 'Stops in order of travel' })
  @IsArray() @ArrayMinSize(2)
  @ValidateNested({ each: true })
  @Type(() => StopDto)
  stops: StopDto[];
}