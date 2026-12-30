import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID, Length, Matches, ValidateIf } from 'class-validator';
import { IsAbsoluteDateTime } from '../../common/absolute-datetime.js';
import { ManagementPaginationDto } from '../../common/pagination.js';

export const ENTRY_TYPES = ['SETTLEMENT', 'REFUND', 'PAYOUT', 'PAYOUT_REVERSAL'] as const;
export const REVERSAL_TYPES = ['RETURNED', 'FAILED', 'RECORDED_IN_ERROR'] as const;
const CURRENCY = /^[A-Z]{3}$/;
const MONTH = /^20\d{2}-(?:0[1-9]|1[0-2])$/;
const PERCENT = /^(?:100(?:\.0{1,4})?|\d{1,2}(?:\.\d{1,4})?)$/;
const AMOUNT = /^(?=.*[1-9])(?:0|[1-9]\d{0,13})(?:\.\d{1,6})?$/;
const REFERENCE = /^(?=(?:[^A-Za-z0-9]*[A-Za-z0-9]){6})[\x20-\x7e]+$/;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9:_-]{8,120}$/;

// Requests

export class CommissionUpdateDto {
  @ApiProperty({ example: '12.5', description: 'Percentage from 0 to 100 with up to four decimals' })
  @IsString() @Matches(PERCENT, { message: 'commissionRatePercent must be a decimal string from 0 to 100' })
  commissionRatePercent!: string;
}

export class FinanceEntryQueryDto extends ManagementPaginationDto {
  @ApiPropertyOptional({ enum: ['asc', 'desc'], default: 'desc' })
  @IsOptional() @IsIn(['asc', 'desc']) sortOrder: 'asc' | 'desc' = 'desc';
  @ApiPropertyOptional({ enum: ENTRY_TYPES, description: 'PAYOUT lists the payout history' })
  @IsOptional() @IsIn(ENTRY_TYPES) type?: typeof ENTRY_TYPES[number];
  @ApiPropertyOptional({ example: 'INR' }) @IsOptional() @Matches(CURRENCY) currency?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() stationId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() statementId?: string;
  @ApiPropertyOptional({ format: 'date-time', description: 'Posting time; supply from and to together' })
  @IsOptional() @IsAbsoluteDateTime() from?: string;
  @ApiPropertyOptional({ format: 'date-time', description: 'Exclusive; at most 366 days after from' })
  @IsOptional() @IsAbsoluteDateTime() to?: string;
}
export class AdminFinanceEntryQueryDto extends FinanceEntryQueryDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() organizationId?: string;
}

export class FinanceStatementQueryDto extends ManagementPaginationDto {
  @ApiPropertyOptional({ enum: ['asc', 'desc'], default: 'desc' })
  @IsOptional() @IsIn(['asc', 'desc']) sortOrder: 'asc' | 'desc' = 'desc';
  @ApiPropertyOptional({ example: 'INR' }) @IsOptional() @Matches(CURRENCY) currency?: string;
}
export class AdminFinanceStatementQueryDto extends FinanceStatementQueryDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() organizationId?: string;
}

export class FinanceStationQueryDto extends ManagementPaginationDto {
  @ApiProperty({ format: 'date-time', description: 'Posting time, inclusive' })
  @IsAbsoluteDateTime() from!: string;
  @ApiProperty({ format: 'date-time', description: 'Posting time, exclusive; at most 366 days after from' })
  @IsAbsoluteDateTime() to!: string;
  @ApiPropertyOptional({ example: 'INR' }) @IsOptional() @Matches(CURRENCY) currency?: string;
}
export class AdminFinanceStationQueryDto extends FinanceStationQueryDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() organizationId?: string;
}

export class FinanceUnreconciledQueryDto extends ManagementPaginationDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() organizationId?: string;
}
export class FinanceOrganizationQueryDto extends ManagementPaginationDto {}

export class StatementPreviewQueryDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() organizationId!: string;
  @ApiPropertyOptional({ example: 'INR', description: 'Defaults to the organization currency' })
  @IsOptional() @Matches(CURRENCY) currency?: string;
}

export class StatementFinalizeDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() organizationId!: string;
  @ApiProperty({ example: 'INR' }) @IsString() @Matches(CURRENCY) currency!: string;
  @ApiProperty({ example: '2026-11', description: 'Completed calendar month in the organization timezone' })
  @IsString() @Matches(MONTH, { message: 'statementMonth must be YYYY-MM' }) statementMonth!: string;
}

export class PayoutRecordDto {
  @ApiProperty({ format: 'uuid', description: 'Must be the organization of the statement' })
  @IsUUID() organizationId!: string;
  @ApiProperty({ example: 'INR', description: 'Must be the currency of the statement' })
  @IsString() @Matches(CURRENCY) currency!: string;
  @ApiProperty({ example: '900.00', description: 'Amount the bank actually transferred, in whole minor units' })
  @IsString() @Matches(AMOUNT, { message: 'amount must be a positive decimal string' }) amount!: string;
  @ApiProperty({ minLength: 6, maxLength: 100, description: 'Bank transaction reference or UTR' })
  @IsString() @Length(6, 100) @Matches(REFERENCE,
    { message: 'bankReference needs at least six letters or digits' }) bankReference!: string;
  @ApiProperty({ format: 'date-time', description: 'When the bank completed the transfer' })
  @IsAbsoluteDateTime() bankEventAt!: string;
  @ApiPropertyOptional({ minLength: 3, maxLength: 500, description:
    'Required when a refund after the transfer reduced the eligible balance. Visible to the owner' })
  @ValidateIf((_, value) => value !== undefined) @IsString() @Length(3, 500) @Matches(/\S/) reason?: string;
  @ApiProperty({ minLength: 8, maxLength: 120 })
  @IsString() @Matches(IDEMPOTENCY_KEY) idempotencyKey!: string;
}

export class PayoutReversalDto {
  @ApiProperty({ enum: REVERSAL_TYPES }) @IsIn(REVERSAL_TYPES)
  reversalType!: typeof REVERSAL_TYPES[number];
  @ApiProperty({ minLength: 6, maxLength: 100, description:
    'Reference of the return or rejection, or of the evidence that the record was wrong' })
  @IsString() @Length(6, 100) @Matches(REFERENCE,
    { message: 'bankReference needs at least six letters or digits' }) bankReference!: string;
  @ApiPropertyOptional({ format: 'date-time', description:
    'Required for RETURNED and FAILED; not accepted for RECORDED_IN_ERROR' })
  @ValidateIf((_, value) => value !== undefined) @IsAbsoluteDateTime() bankEventAt?: string;
  @ApiProperty({ minLength: 3, maxLength: 500, description: 'Visible to the owner' })
  @IsString() @Length(3, 500) @Matches(/\S/) reason!: string;
  @ApiProperty({ minLength: 8, maxLength: 120 })
  @IsString() @Matches(IDEMPOTENCY_KEY) idempotencyKey!: string;
}

// Responses. Money is always a six-decimal string.

export class CommissionResponseDto {
  @ApiProperty({ format: 'uuid' }) organizationId!: string;
  @ApiProperty({ description: 'False until a Super Admin sets a rate; zero is a configured rate' })
  configured!: boolean;
  @ApiProperty({ type: String, nullable: true, example: '12.5000' }) commissionRatePercent!: string | null;
}

export class FinanceTotalsResponseDto {
  @ApiProperty() grossCollected!: string;
  @ApiProperty() grossRefunded!: string;
  @ApiProperty() netCollected!: string;
  @ApiProperty() taxCollected!: string;
  @ApiProperty() taxRefunded!: string;
  @ApiProperty() netTax!: string;
  @ApiProperty() commissionEarned!: string;
  @ApiProperty() commissionReversed!: string;
  @ApiProperty() netCommission!: string;
  @ApiProperty({ description: 'netCollected minus netCommission; includes netTax' })
  organizationEarnings!: string;
  @ApiProperty() payoutsTotal!: string;
  @ApiProperty() payoutsReversed!: string;
}

export class FinancePeriodResponseDto extends FinanceTotalsResponseDto {
  @ApiProperty({ format: 'uuid' }) organizationId!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({ example: '2026-11' }) statementMonth!: string;
  @ApiProperty() timezone!: string;
  @ApiProperty({ format: 'date-time' }) periodStart!: Date;
  @ApiProperty({ format: 'date-time', description: 'Exclusive' }) periodEnd!: Date;
  @ApiProperty({ description: 'Carried from earlier periods; may be negative' }) openingBalance!: string;
  @ApiProperty() closingBalance!: string;
}

export class FinancePreviewResponseDto extends FinancePeriodResponseDto {
  @ApiProperty({ type: String, nullable: true, example: '2026-10',
    description: 'Earliest month without a finalized statement; null before the first entry' })
  nextStatementMonth!: string | null;
}

export class FinanceSummaryResponseDto extends CommissionResponseDto {
  @ApiProperty({ type: FinancePreviewResponseDto, isArray: true,
    description: 'Current month per currency; closingBalance is the present payable balance' })
  accounts!: FinancePreviewResponseDto[];
}

export class FinanceOrganizationResponseDto extends FinanceSummaryResponseDto {
  @ApiProperty() organizationName!: string;
  @ApiProperty() organizationStatus!: string;
}

export class FinanceEntryResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) organizationId!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({ enum: ENTRY_TYPES }) type!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) stationId!: string | null;
  @ApiProperty({ type: String, nullable: true }) stationName!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) invoiceId!: string | null;
  @ApiProperty({ type: String, nullable: true }) invoiceNumber!: string | null;
  @ApiProperty({ type: String, nullable: true }) commissionRatePercent!: string | null;
  @ApiProperty() grossAmount!: string;
  @ApiProperty() taxAmount!: string;
  @ApiProperty() commissionAmount!: string;
  @ApiProperty({ description: 'Signed effect on the organization balance' }) payableAmount!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true, description: 'Statement a payout belongs to' })
  statementId!: string | null;
  @ApiProperty({ type: String, nullable: true }) bankReference!: string | null;
  @ApiProperty({ type: Date, format: 'date-time', nullable: true }) bankEventAt!: Date | null;
  @ApiProperty({ type: String, nullable: true }) reason!: string | null;
  @ApiProperty({ enum: REVERSAL_TYPES, nullable: true }) reversalType!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) reversesEntryId!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true,
    description: 'Set on a payout that has been reversed' }) reversedByEntryId!: string | null;
  @ApiProperty({ format: 'date-time' }) postedAt!: Date;
}
export class AdminFinanceEntryResponseDto extends FinanceEntryResponseDto {
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) recordedByUserId!: string | null;
}

export class FinanceStatementResponseDto extends FinancePeriodResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ description: 'Active payout recorded for this statement' }) paidAmount!: string;
  @ApiProperty({ format: 'date-time' }) finalizedAt!: Date;
}
export class FinanceStatementDetailResponseDto extends FinanceStatementResponseDto {
  @ApiProperty({ description:
    'Closing balance after later payouts and later refunds of closed earnings; may be negative' })
  outstandingPayable!: string;
  @ApiProperty({ description:
    'Amount that can be paid now in whole minor units; zero when the statement has an active payout' })
  eligiblePayoutAmount!: string;
  @ApiProperty({ type: FinanceEntryResponseDto, isArray: true }) payouts!: FinanceEntryResponseDto[];
}

export class FinanceStationResponseDto {
  @ApiProperty({ format: 'uuid' }) organizationId!: string;
  @ApiProperty({ format: 'uuid' }) stationId!: string;
  @ApiProperty() stationName!: string;
  @ApiProperty() currency!: string;
  @ApiProperty() grossCollected!: string;
  @ApiProperty() grossRefunded!: string;
  @ApiProperty() netCollected!: string;
  @ApiProperty() netTax!: string;
  @ApiProperty() netCommission!: string;
  @ApiProperty() organizationEarnings!: string;
}

export class FinanceUnreconciledResponseDto {
  @ApiProperty({ format: 'uuid' }) organizationId!: string;
  @ApiProperty({ format: 'uuid' }) invoiceId!: string;
  @ApiProperty() invoiceNumber!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({ description: 'Collected without an organization entry' }) collectedAmount!: string;
  @ApiProperty({ description: 'Refunded without an organization entry' }) refundedAmount!: string;
  @ApiProperty({ enum: ['NO_COMMISSION_TERMS', 'ENTRY_MISSING'] }) reason!: string;
  @ApiProperty({ type: Date, format: 'date-time', nullable: true }) issuedAt!: Date | null;
}
