import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

export class AssignDriverDto {
  @ApiProperty({ description: 'ID of a user with the driver role' })
  @IsUUID()
  driverId: string;
}