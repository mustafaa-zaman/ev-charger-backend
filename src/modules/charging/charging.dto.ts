import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsString, IsUUID, Length, Max, Min, ValidateIf } from 'class-validator';

export class QrResolveDto {
  @ApiProperty() @IsString() @Length(8, 512) code!: string;
}
export class ChargingStartDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() connectorId!: string;
  @ApiPropertyOptional({ format: 'uuid' }) @ValidateIf((_object, value) => value !== undefined) @IsUUID() vehicleId?: string;
  @ApiProperty() @IsString() @Length(8, 150) idempotencyKey!: string;
}
export class ChargingStopDto {
  @ApiProperty() @IsString() @Length(8, 150) idempotencyKey!: string;
}
export class ChargingStartResponseDto {
  @ApiProperty({ format: 'uuid' }) sessionId!: string;
  @ApiProperty({ format: 'uuid' }) commandId!: string;
  @ApiProperty({ enum: ['START_REQUESTED'] }) status!: 'START_REQUESTED';
}
export class ChargingStopResponseDto {
  @ApiProperty({ format: 'uuid' }) sessionId!: string;
  @ApiProperty({ format: 'uuid' }) commandId!: string;
  @ApiProperty({ enum: ['STOP_REQUESTED'] }) status!: 'STOP_REQUESTED';
}
export class ChargingListQueryDto {
  @ApiPropertyOptional({ type: 'integer', default: 1 }) @Type(() => Number) @IsInt() @Min(1) @Max(1000000) page = 1;
  @ApiPropertyOptional({ type: 'integer', default: 20 }) @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 20;
}
export class QrResolvedResponseDto {
  @ApiProperty() stationId!: string;
  @ApiPropertyOptional({ nullable: true }) evseId!: string | null;
  @ApiPropertyOptional({ nullable: true }) connectorId!: string | null;
  @ApiPropertyOptional({ nullable: true, description: 'Only an eligible reservation belonging to this customer' })
  reservationId!: string | null;
  @ApiProperty() canStart!: boolean;
  @ApiPropertyOptional({nullable:true}) reasonCode!:string|null;
}
export class ChargingLiveMetricsResponseDto {
  @ApiPropertyOptional({ nullable: true }) consumedEnergyKwh!: string | null;
  @ApiPropertyOptional({ nullable: true }) elapsedDurationSeconds!: string | null;
  @ApiPropertyOptional({ nullable: true }) estimatedCost!: string | null;
  @ApiPropertyOptional({ nullable: true, type: 'object', additionalProperties: true })
  tariff!: { id: string; source: string | null; components: unknown[] } | null;
  @ApiPropertyOptional({ nullable: true }) currency!: string | null;
  @ApiPropertyOptional({ nullable: true }) meterTimestamp!: Date | null;
  @ApiPropertyOptional({ nullable: true }) powerKw!: string | null;
  @ApiPropertyOptional({ nullable: true }) voltageV!: string | null;
  @ApiPropertyOptional({ nullable: true }) currentA!: string | null;
  @ApiPropertyOptional({ nullable: true }) electricalTelemetryTimestamp!: Date | null;
  @ApiProperty({ type: [String] }) supportedTelemetry!: string[];
}
export class ChargingSessionResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() stationId!: string;
  @ApiProperty() connectorId!: string;
  @ApiPropertyOptional({ nullable: true }) vehicleId!: string | null;
  @ApiProperty() status!: string;
  @ApiPropertyOptional({nullable:true,format:'date-time',description:'Charger-reported connection timeout after command dispatch; null when unsupported or unverified'})
  pendingStartDeadline!:Date|null;
  @ApiProperty({enum:['NONE','PENDING','FINALIZED']})
  cancellationStatus!:'NONE'|'PENDING'|'FINALIZED';
  @ApiPropertyOptional({ nullable: true }) startedAt!: Date | null;
  @ApiPropertyOptional({ nullable: true }) stoppedAt!: Date | null;
  @ApiPropertyOptional({ nullable: true }) energyKwh!: string | null;
  @ApiPropertyOptional({ nullable: true }) durationSeconds!: string | null;
  @ApiProperty() createdAt!: Date;
  @ApiPropertyOptional({ type: ChargingLiveMetricsResponseDto })
  metrics?: ChargingLiveMetricsResponseDto;
}
export class PendingStartCancellationResponseDto {
  @ApiProperty({format:'uuid'}) sessionId!:string;
  @ApiProperty({enum:['CANCELLED','CANCELLATION_PENDING']})
  status!:'CANCELLED'|'CANCELLATION_PENDING';
  @ApiPropertyOptional({nullable:true,format:'date-time'})
  pendingStartDeadline!:Date|null;
}
export class MeterValueResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() measuredAt!: Date;
  @ApiProperty() measurand!: string;
  @ApiProperty() value!: string;
  @ApiProperty() unit!: string;
  @ApiProperty() sourceProtocol!: string;
}
export class ChargingEventResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() eventType!: string;
  @ApiPropertyOptional({ nullable: true }) previousStatus!: string | null;
  @ApiPropertyOptional({ nullable: true }) newStatus!: string | null;
  @ApiProperty() occurredAt!: Date;
  @ApiProperty() source!: string;
}
export class ChargingSummaryResponseDto extends ChargingSessionResponseDto {
  @ApiPropertyOptional({ nullable: true }) paymentStatus!: string | null;
  @ApiPropertyOptional({ nullable: true }) paymentSettled!: boolean | null;
}
