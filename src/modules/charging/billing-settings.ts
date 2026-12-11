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
  const org=await tx.organization.findUnique({where:{id:organizationId},
    select:{country_code:true,default_currency:true}});
  if(!org)throw new Error('Organization missing for business settings');
  const [own,platform]=await Promise.all([
    tx.organizationSetting.findUnique({where:{organization_id:organizationId}}),
    tx.platformSetting.findUnique({where:{country_code_currency:{
      country_code:org.country_code,currency:org.default_currency}}}),
  ]);
  const rate=inherited(own?.charging_rate_per_kwh,platform?.charging_rate_per_kwh);
  const billing=inherited(own?.deferred_billing_enabled,
    platform?.deferred_billing_enabled,true);
  const reservationEnabled=inherited(own?.reservation_enabled_override,
    platform?.reservation_enabled,own?.reservation_enabled??false);
  const reservationRequired=inherited(own?.reservation_required_override,
    platform?.reservation_required,false);
  const reservationFee=inherited(own?.reservation_fee_override,platform?.reservation_fee);
  const cancellationFee=inherited(own?.cancellation_fee_override,
    platform?.cancellation_fee);
  const taxRate=inherited(own?.tax_rate_override,platform?.tax_rate);
  const taxInclusive=inherited(own?.tax_inclusive_override,platform?.tax_inclusive);
  return {countryCode:org.country_code,currency:org.default_currency,
    defaultTariffId:own?.default_tariff_id??null,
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
