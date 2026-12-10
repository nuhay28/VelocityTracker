import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

export class CreateReportDto {
  @ApiProperty({ description: 'ID of the bus the report is about' })
  @IsUUID()
  busId: string;

  @ApiProperty({ enum: ['breakdown', 'overcrowded', 'delay', 'other'] })
  @IsIn(['breakdown', 'overcrowded', 'delay', 'other'])
  type: 'breakdown' | 'overcrowded' | 'delay' | 'other';

  @ApiProperty({ example: 'The bus stopped near Gotera and is not moving' })
  @IsString() @MinLength(5) @MaxLength(500)
  description: string;
}
