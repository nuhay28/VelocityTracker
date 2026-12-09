import { ApiProperty } from '@nestjs/swagger';
import { IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

export class CreateBusDto {
  @ApiProperty({ example: 'AA-12345' })
  @IsString() @MinLength(3) @MaxLength(20)
  plateNumber: string;

  @ApiProperty({ description: 'ID of an existing route' })
  @IsUUID()
  routeId: string;
}