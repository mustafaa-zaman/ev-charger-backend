import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, Length, Matches } from 'class-validator';

export class StaffActionDto {
  @ApiProperty({minLength:3,maxLength:500})
  @IsString() @Length(3,500) @Matches(/\S/)
  reason!:string;
}

export class StaffStopDto extends StaffActionDto {
  @ApiProperty({minLength:8,maxLength:120})
  @IsString() @Matches(/^[A-Za-z0-9:_-]{8,120}$/)
  idempotencyKey!:string;
}

export class StaffStopResponseDto {
  @ApiProperty() sessionId!:string;
  @ApiProperty() commandId!:string;
  @ApiProperty({enum:['STOP_REQUESTED']}) status!:'STOP_REQUESTED';
}

export class StaffCancelResponseDto {
  @ApiProperty() reservationId!:string;
  @ApiProperty({enum:['CANCELLED']}) status!:'CANCELLED';
  @ApiPropertyOptional() commandId?:string;
}

export class StaffForceCloseResponseDto {
  @ApiProperty() sessionId!:string;
  @ApiProperty({enum:['FAILED']}) status!:'FAILED';
  @ApiProperty() failureCode!:string;
}
