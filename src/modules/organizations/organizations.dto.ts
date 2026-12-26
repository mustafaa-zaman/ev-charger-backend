import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional } from 'class-validator';
import { ManagementPaginationDto } from '../../common/pagination.js';
import { IsAbsoluteDateTime } from '../../common/absolute-datetime.js';

export class OrganizationListQueryDto extends ManagementPaginationDto {}

export class OrganizationReportQueryDto {
  @ApiPropertyOptional({ format: 'date-time' }) @IsOptional() @IsAbsoluteDateTime() from?: string;
  @ApiPropertyOptional({ format: 'date-time' }) @IsOptional() @IsAbsoluteDateTime() to?: string;
}
