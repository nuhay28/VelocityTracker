import {
  Controller, Get, NotFoundException, Post, Query, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { Role } from '../common/enums/role.enum.js';
import type { JwtPayload } from '../common/interfaces/authenticated-request.interface.js';
import type { UploadedImageFile } from '../uploads/uploaded-file.interface.js';
import { MAX_UPLOAD_BYTES } from '../uploads/uploads.service.js';
import { FindUsersQueryDto } from './dto/find-users-query.dto.js';
import { UsersService } from './users.service.js';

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

  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } },
  })
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } }))
  @Post('me/avatar')
  uploadAvatar(
    @CurrentUser() current: JwtPayload,
    @UploadedFile() file: UploadedImageFile | undefined,
  ) {
    return this.users.updateAvatar(current.sub, file);
  }

  @Roles(Role.Admin)
  @Get()
  findAll(@Query() query: FindUsersQueryDto) {
    return this.users.findAll(query.role).map((u) => this.users.toPublic(u));
  }
}
