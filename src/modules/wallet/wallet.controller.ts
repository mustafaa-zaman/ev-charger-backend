import { Controller, Get, Inject, Param, ParseUUIDPipe, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { ApiDataResponse, ResponseMessage } from '../../common/api-response.js';
import type { AuthenticatedRequest } from '../auth/access.guard.js';
import { WalletBalanceDto, WalletOutstandingBillDto, WalletQueryDto, WalletTransactionQueryDto, WalletTransactionResponseDto } from './wallet.dto.js';
import { WalletService } from './wallet.service.js';

class WalletBalancesDto {
  @ApiProperty({ type: [WalletBalanceDto] }) wallets!: WalletBalanceDto[];
  @ApiProperty({type:[WalletOutstandingBillDto]}) outstandingBills!: WalletOutstandingBillDto[];
}
@ApiTags('wallet') @ApiBearerAuth() @Controller({ path: 'wallet', version: '1' })
export class WalletController {
  constructor(@Inject(WalletService) private readonly wallet: WalletService) {}
  @Get() @ApiOperation({ summary: 'My actual wallet balances by currency' })
  @ApiDataResponse(WalletBalancesDto)
  balances(@Req() request: AuthenticatedRequest, @Query() query: WalletQueryDto) {
    return this.wallet.balances(request.auth!.userId, query);
  }
  @Get('transactions') @ApiOperation({ summary: 'My wallet transactions' })
  @ApiDataResponse(WalletTransactionResponseDto, { array: true, paginated: true })
  @ResponseMessage('Records fetched successfully')
  transactions(@Req() request: AuthenticatedRequest, @Query() query: WalletTransactionQueryDto) {
    return this.wallet.transactions(request.auth!.userId, query);
  }
  @Get('transactions/:id') @ApiOperation({ summary: 'My wallet transaction details' })
  @ApiDataResponse(WalletTransactionResponseDto)
  transaction(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.wallet.transaction(request.auth!.userId, id);
  }
}
