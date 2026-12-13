import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';

export class AssignTicketerDto {
  @ApiPropertyOptional({
    nullable: true,
    description: 'ID of a user with the ticketer role, or null to unassign',
  })
  @IsOptional()
  @IsUUID()
  ticketerId: string | null;
}
