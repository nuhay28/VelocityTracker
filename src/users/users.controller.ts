import { Controller, Get, NotFoundException } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { Role } from '../common/enums/role.enum';
import { JwtPayload } from '../common/interfaces/authenticated-request.interface';
import { UsersService } from './users.service';

@ApiTags('users')
@ApiBearerAuth()
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get('me')
  me(@CurrentUser() current: JwtPayload) {
    const user = this.users.findById(current.sub);
    if (!user) throw new NotFoundException('User not found');
    return this.users.toPublic(user);
  }

  @Roles(Role.Admin)
  @Get()
  findAll() {
    return this.users.findAll().map((u) => this.users.toPublic(u));
  }
}