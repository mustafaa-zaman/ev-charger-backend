import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Inject, Param, ParseUUIDPipe, Patch, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AccessGuard, type AuthenticatedRequest } from '../auth/access.guard.js';
import { SessionListQueryDto, UpdateProfileDto, UserProfileResponseDto, UserSessionResponseDto } from './users.dto.js';
import { ApiDataResponse, ApiStandardResponse, ResponseMessage } from '../../common/api-response.js';
import { UsersService } from './users.service.js';

@ApiTags('users')
@ApiBearerAuth()
@UseGuards(AccessGuard)
@Controller({ path: 'users/me', version: '1' })
export class UsersController {
  constructor(@Inject(UsersService) private readonly users: UsersService) {}

  @Get()
  @ApiOperation({ summary: 'Own profile' })
  @ApiDataResponse(UserProfileResponseDto)
  me(@Req() request: AuthenticatedRequest) { return this.users.me(request.auth!.userId); }

  @Patch()
  @ApiOperation({ summary: 'Update own non-verified profile fields' })
  @ApiDataResponse(UserProfileResponseDto)
  update(@Req() request: AuthenticatedRequest, @Body() body: UpdateProfileDto) {
    return this.users.update(request.auth!.userId, body);
  }

  @Delete()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Request account closure and revoke all sessions' })
  @ApiStandardResponse(202, 'Account closure requested')
  async close(@Req() request: AuthenticatedRequest): Promise<void> {
    await this.users.requestClosure(request.auth!.userId);
  }

  @Get('sessions')
  @ApiOperation({ summary: 'Active device sessions' })
  @ApiDataResponse(UserSessionResponseDto, { array: true, paginated: true })
  @ResponseMessage('Records fetched successfully')
  sessions(@Req() request: AuthenticatedRequest, @Query() query: SessionListQueryDto) {
    return this.users.sessions(request.auth!.userId, query.page, query.limit);
  }

  @Delete('sessions/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Revoke own device session' })
  @ApiStandardResponse()
  async revoke(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) sessionId: string): Promise<void> {
    await this.users.revokeSession(request.auth!.userId, sessionId);
  }
}
