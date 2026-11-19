import { Body, Controller, Get, Inject, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiDataResponse, ResponseMessage } from '../../common/api-response.js';
import type { AuthenticatedRequest } from '../auth/access.guard.js';
import { CreateTicketDto, SupportMessageResponseDto, TicketDetailDto, TicketListQueryDto,
  TicketMessageDto, TicketResponseDto } from './support.dto.js';
import { SupportService } from './support.service.js';

@ApiTags('support') @ApiBearerAuth() @Controller({ path: 'support/tickets', version: '1' })
export class SupportController {
  constructor(@Inject(SupportService) private readonly support: SupportService) {}
  @Post() @ApiOperation({ summary: 'Create my support ticket' })
  @ApiDataResponse(TicketResponseDto, { status: 201 })
  create(@Req() request: AuthenticatedRequest, @Body() body: CreateTicketDto) {
    return this.support.create(request.auth!.userId, body);
  }
  @Get() @ApiOperation({ summary: 'List my support tickets' })
  @ApiDataResponse(TicketResponseDto, { array: true, paginated: true })
  @ResponseMessage('Records fetched successfully')
  list(@Req() request: AuthenticatedRequest, @Query() query: TicketListQueryDto) {
    return this.support.list(request.auth!.userId, query);
  }
  @Get(':id') @ApiOperation({ summary: 'My support ticket and customer-visible messages' })
  @ApiDataResponse(TicketDetailDto)
  get(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.support.get(request.auth!.userId, id);
  }
  @Post(':id/messages') @ApiOperation({ summary: 'Reply to my open support ticket' })
  @ApiDataResponse(SupportMessageResponseDto, { status: 201 })
  reply(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string,
    @Body() body: TicketMessageDto) {
    return this.support.reply(request.auth!.userId, id, body.message);
  }
}
