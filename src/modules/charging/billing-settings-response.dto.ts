import { ApiProperty } from '@nestjs/swagger';

const source = ['ORGANIZATION','PLATFORM','UNCONFIGURED'] as const;

/** Effective settings returned by both platform and organization management APIs. */
export class BillingSettingsResponseDto {
  @ApiProperty({format:'uuid'}) organizationId!:string;
  @ApiProperty() countryCode!:string;
  @ApiProperty() currency!:string;
  @ApiProperty({type:String,format:'uuid',nullable:true}) defaultTariffId!:string|null;
  @ApiProperty({type:String,nullable:true}) chargingRatePerKwh!:string|null;
  @ApiProperty({enum:source}) chargingRateSource!:string;
  @ApiProperty() deferredBillingEnabled!:boolean;
  @ApiProperty({enum:source}) billingSource!:string;
  @ApiProperty() reservationEnabled!:boolean;
  @ApiProperty({enum:source}) reservationEnabledSource!:string;
  @ApiProperty() reservationRequired!:boolean;
  @ApiProperty({enum:source}) reservationRequiredSource!:string;
  @ApiProperty({type:String,nullable:true}) reservationFee!:string|null;
  @ApiProperty({enum:source}) reservationFeeSource!:string;
  @ApiProperty({type:String,nullable:true}) cancellationFee!:string|null;
  @ApiProperty({enum:source}) cancellationFeeSource!:string;
  @ApiProperty({type:String,nullable:true}) taxRate!:string|null;
  @ApiProperty({enum:source}) taxRateSource!:string;
  @ApiProperty() taxInclusive!:boolean;
  @ApiProperty({enum:source}) taxInclusiveSource!:string;
}
