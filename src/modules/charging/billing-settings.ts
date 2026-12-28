import type { Prisma } from '../../generated/prisma/client.js';

type Tx = Prisma.TransactionClient;
type Source = 'ORGANIZATION'|'PLATFORM'|'UNCONFIGURED';
function inherited<T>(own:T|null|undefined,platform:T|null|undefined,
  fallback:T|null=null):{value:T|null;source:Source}{
  if(own!==null&&own!==undefined)return {value:own,source:'ORGANIZATION'};
  if(platform!==null&&platform!==undefined)return {value:platform,source:'PLATFORM'};
  return {value:fallback,source:'UNCONFIGURED'};
}

/** All lookups occur in the caller's transaction; null is inheritance, zero/false override. */
export async function organizationBillingSettings(tx:Tx,organizationId:string){
  const [settings]=await tx.$queryRaw<Array<{
    country_code:string;default_currency:string;default_tariff_id:string|null;
    organization_rate:Prisma.Decimal|null;platform_rate:Prisma.Decimal|null;
    organization_billing:boolean|null;platform_billing:boolean|null;
    organization_reservation_enabled:boolean|null;platform_reservation_enabled:boolean|null;
    legacy_reservation_enabled:boolean|null;
    organization_reservation_required:boolean|null;platform_reservation_required:boolean|null;
    organization_reservation_fee:Prisma.Decimal|null;platform_reservation_fee:Prisma.Decimal|null;
    organization_cancellation_fee:Prisma.Decimal|null;platform_cancellation_fee:Prisma.Decimal|null;
    organization_tax_rate:Prisma.Decimal|null;platform_tax_rate:Prisma.Decimal|null;
    organization_tax_inclusive:boolean|null;platform_tax_inclusive:boolean|null;
  }>>`
    SELECT o.country_code,o.default_currency,s.default_tariff_id,
      s.charging_rate_per_kwh AS organization_rate,p.charging_rate_per_kwh AS platform_rate,
      s.deferred_billing_enabled AS organization_billing,p.deferred_billing_enabled AS platform_billing,
      s.reservation_enabled_override AS organization_reservation_enabled,
      p.reservation_enabled AS platform_reservation_enabled,s.reservation_enabled AS legacy_reservation_enabled,
      s.reservation_required_override AS organization_reservation_required,
      p.reservation_required AS platform_reservation_required,
      s.reservation_fee_override AS organization_reservation_fee,p.reservation_fee AS platform_reservation_fee,
      s.cancellation_fee_override AS organization_cancellation_fee,p.cancellation_fee AS platform_cancellation_fee,
      s.tax_rate_override AS organization_tax_rate,p.tax_rate AS platform_tax_rate,
      s.tax_inclusive_override AS organization_tax_inclusive,p.tax_inclusive AS platform_tax_inclusive
    FROM organizations o
    LEFT JOIN organization_settings s ON s.organization_id=o.id
    LEFT JOIN platform_settings p ON p.country_code=o.country_code AND p.currency=o.default_currency
    WHERE o.id=${organizationId}::uuid`;
  if(!settings)throw new Error('Organization missing for business settings');
  const rate=inherited(settings.organization_rate,settings.platform_rate);
  const billing=inherited(settings.organization_billing,settings.platform_billing,true);
  const reservationEnabled=inherited(settings.organization_reservation_enabled,
    settings.platform_reservation_enabled,settings.legacy_reservation_enabled??false);
  const reservationRequired=inherited(settings.organization_reservation_required,
    settings.platform_reservation_required,false);
  const reservationFee=inherited(settings.organization_reservation_fee,settings.platform_reservation_fee);
  const cancellationFee=inherited(settings.organization_cancellation_fee,settings.platform_cancellation_fee);
  const taxRate=inherited(settings.organization_tax_rate,settings.platform_tax_rate);
  const taxInclusive=inherited(settings.organization_tax_inclusive,settings.platform_tax_inclusive);
  return {countryCode:settings.country_code,currency:settings.default_currency,
    defaultTariffId:settings.default_tariff_id,
    chargingRatePerKwh:rate.value,chargingRateSource:rate.source,
    deferredBillingEnabled:billing.value===true,billingSource:billing.source,
    reservationEnabled:reservationEnabled.value===true,
    reservationEnabledSource:reservationEnabled.source,
    reservationRequired:reservationRequired.value===true,
    reservationRequiredSource:reservationRequired.source,
    reservationFee:reservationFee.value,reservationFeeSource:reservationFee.source,
    cancellationFee:cancellationFee.value,cancellationFeeSource:cancellationFee.source,
    taxRate:taxRate.value,taxRateSource:taxRate.source,
    taxInclusive:taxInclusive.value===true,taxInclusiveSource:taxInclusive.source};
}

/** The effective organization billing contract used by both management APIs. */
export function billingSettingsResponse(s:Awaited<ReturnType<typeof organizationBillingSettings>>){
  return {countryCode:s.countryCode,currency:s.currency,
    defaultTariffId:s.defaultTariffId,
    chargingRatePerKwh:s.chargingRatePerKwh?.toFixed(6)??null,
    chargingRateSource:s.chargingRateSource,
    deferredBillingEnabled:s.deferredBillingEnabled,billingSource:s.billingSource,
    reservationEnabled:s.reservationEnabled,
    reservationEnabledSource:s.reservationEnabledSource,
    reservationRequired:s.reservationRequired,
    reservationRequiredSource:s.reservationRequiredSource,
    reservationFee:s.reservationFee?.toFixed(6)??null,
    reservationFeeSource:s.reservationFeeSource,
    cancellationFee:s.cancellationFee?.toFixed(6)??null,
    cancellationFeeSource:s.cancellationFeeSource,
    taxRate:s.taxRate?.toFixed(4)??null,taxRateSource:s.taxRateSource,
    taxInclusive:s.taxInclusive,taxInclusiveSource:s.taxInclusiveSource};
}
