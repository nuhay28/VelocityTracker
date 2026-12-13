import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';

export class ListRoutesQueryDto {
  @ApiPropertyOptional({ example: 'Megenagna', description: 'Filter by code, number, corridor, or stop name' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ example: 'Anbessa', description: 'Filter by operator (Anbessa, Sheger, Custom)' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  operator?: string;

  @ApiPropertyOptional({
    default: false,
    description: 'Include full road shape coordinates in list response (default false for compactness)',
  })
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  includeShape?: boolean;
}
