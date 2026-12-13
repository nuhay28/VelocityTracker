import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional } from 'class-validator';
import { Role } from '../../common/enums/role.enum.js';

export class FindUsersQueryDto {
  @ApiPropertyOptional({ enum: Role, description: 'Optional filter by user role' })
  @IsOptional()
  @IsEnum(Role)
  role?: Role;
}
