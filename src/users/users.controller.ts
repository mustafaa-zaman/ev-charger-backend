import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Inject, Param, ParseUUIDPipe, Patch, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AccessGuard, type AuthenticatedRequest } from '../auth/access.guard.js';
import { UpdateProfileDto } from './users.dto.js';
import { UsersService } from './users.service.js';

@ApiTags('users')
@ApiBearerAuth()
@UseGuards(AccessGuard)
@Controller({ path: 'users/me', version: '1' })
export class UsersController {
  constructor(@Inject(UsersService) private readonly users: UsersService) {}

  @Get()
  @ApiOperation({ summary: 'Own profile' })
  me(@Req() request: AuthenticatedRequest) { return this.users.me(request.auth!.userId); }

  @Patch()
  @ApiOperation({ summary: 'Update own non-verified profile fields' })
  update(@Req() request: AuthenticatedRequest, @Body() body: UpdateProfileDto) {
    return this.users.update(request.auth!.userId, body);
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Request account closure and revoke all sessions' })
  async close(@Req() request: AuthenticatedRequest): Promise<void> {
    await this.users.requestClosure(request.auth!.userId);
  }

  @Get('sessions')
  @ApiOperation({ summary: 'Active device sessions' })
  sessions(@Req() request: AuthenticatedRequest) { return this.users.sessions(request.auth!.userId); }

  @Delete('sessions/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Revoke own device session' })
  async revoke(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) sessionId: string): Promise<void> {
    await this.users.revokeSession(request.auth!.userId, sessionId);
  }
}
