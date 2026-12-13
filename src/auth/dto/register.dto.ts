import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEmail, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { Role } from '../../common/enums/role.enum.js';

export const SELF_REGISTER_ROLES = [Role.Passenger, Role.Driver, Role.Ticketer] as const;

export class RegisterDto {
  @ApiProperty({ example: 'Nuhamin Hailay' })
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name: string;

  @ApiProperty({ example: 'nuhamin@example.com' })
  @IsEmail()
  email: string;

  @ApiProperty({ minLength: 8 })
  @IsString()
  @MinLength(8)
  @MaxLength(72) // bcrypt only uses the first 72 bytes
  password: string;

  @ApiPropertyOptional({
    enum: SELF_REGISTER_ROLES,
    default: Role.Passenger,
  })
  @IsOptional()
  @IsIn(SELF_REGISTER_ROLES)
  role?: Role;
}
