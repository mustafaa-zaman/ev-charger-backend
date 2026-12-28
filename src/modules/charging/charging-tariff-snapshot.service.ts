import { Prisma } from '../../generated/prisma/client.js';
import { Injectable } from '@nestjs/common';
import { ApiException } from '../../common/api-exception.js';
import type { Prisma as PrismaType } from '../../generated/prisma/client.js';
import { organizationBillingSettings } from './billing-settings.js';

type Tx = PrismaType.TransactionClient;

/**
 * Immutable per-session commercial pricing. This does not charge a card or
 * debit a wallet. The effective tax settings are captured with the price.
 */
@Injectable()
export class ChargingTariffSnapshotService {
  async resolve(tx: Tx, input: {
    organizationId:string;stationId:string;evseId:string;
    connectorId:string;at:Date;
  }) {
    const org=await tx.organization.findUnique({
      where:{id:input.organizationId},select:{name:true,legal_name:true,default_currency:true},
    });
    if (!org) throw new Error('Organization currency missing for session tariff');
    const settings=await organizationBillingSettings(tx,input.organizationId);
    if (!settings.deferredBillingEnabled) throw new ApiException('DEFERRED_BILLING_DISABLED',
      'Organization charging on account is disabled',409);
    const assignments=await tx.tariffAssignment.findMany({where:{
      organization_id:input.organizationId,
      AND:[
        {OR:[{connector_id:input.connectorId},{evse_id:input.evseId},
          {station_id:input.stationId}]},
        {OR:[{valid_from:null},{valid_from:{lte:input.at}}]},
        {OR:[{valid_to:null},{valid_to:{gt:input.at}}]},
      ],
      tariff:{status:'ACTIVE',is_public:true,
        OR:[{valid_from:null},{valid_from:{lte:input.at}}],
        AND:[{OR:[{valid_to:null},{valid_to:{gt:input.at}}]}]},
    },orderBy:[{priority:'asc'},{created_at:'asc'}],
      include:{tariff:{include:{tariff_elements:{orderBy:{sequence:'asc'},
        include:{tariff_price_components:{orderBy:{created_at:'asc'}}}}}}},
    });
    // The exact price is captured BEFORE remote start. Later tariff edits
    // must never change an already running session's financial obligation.
    const selected=assignments.find(a=>a.connector_id===input.connectorId) ??
      assignments.find(a=>!a.connector_id && a.evse_id===input.evseId) ??
      assignments.find(a=>!a.connector_id && !a.evse_id &&
        a.station_id===input.stationId);
    const defaultTariff=!selected && settings.defaultTariffId ? await tx.tariff.findFirst({
      where:{id:settings.defaultTariffId,organization_id:input.organizationId,
        status:'ACTIVE',is_public:true,
        OR:[{valid_from:null},{valid_from:{lte:input.at}}],
        AND:[{OR:[{valid_to:null},{valid_to:{gt:input.at}}]}]},
      include:{tariff_elements:{orderBy:{sequence:'asc'},
        include:{tariff_price_components:{orderBy:{created_at:'asc'}}}}},
    }):null;
    const tariff=selected?.tariff??defaultTariff;
    if (!tariff && settings.chargingRatePerKwh===null) throw new ApiException('TARIFF_NOT_AVAILABLE',
      'No applicable charging price is configured',409);
    if (tariff && tariff.currency!==org.default_currency) throw new ApiException('TARIFF_CURRENCY_MISMATCH',
      'Tariff currency differs from organization currency',409);
    const components: Array<Record<string,unknown>>=[];
    const taxRateFraction=settings.taxRate?.toFixed(4)??'0';
    const taxInclusive=settings.taxInclusive;
    for (const element of tariff?.tariff_elements??[]) {
        const restrictions=element.restrictions as Record<string,unknown>;
        if (Object.keys(restrictions).length) {
          throw new ApiException('TARIFF_UNSUPPORTED','Restricted tariff cannot be priced',409);
        }
        for (const p of element.tariff_price_components) {
          const common={pricePerUnit:p.price_per_unit.toFixed(6),
            taxRateFraction,taxInclusive};
          if (p.component_type==='ENERGY' && p.unit==='KWH') {
            components.push({type:'ENERGY',unit:'KWH',
              stepSizeWh:p.step_size, ...common});
          } else if (p.component_type==='TIME' && p.unit==='MINUTE') {
            components.push({type:'TIME',unit:'MINUTE',
              stepSizeSeconds:p.step_size,...common});
          } else if (p.component_type==='FLAT' && p.unit==='SESSION') {
            components.push({type:'FLAT',unit:'SESSION',...common});
          } else throw new ApiException('TARIFF_UNSUPPORTED','Unsupported tariff component',409);
        }
    }
    if(!tariff && settings.chargingRatePerKwh!==null)components.push({type:'ENERGY',unit:'KWH',
      stepSizeWh:1,pricePerUnit:settings.chargingRatePerKwh.toFixed(6),
      taxRateFraction,taxInclusive});
    if (!components.length) throw new ApiException('TARIFF_UNSUPPORTED',
      'Applicable tariff has no supported prices',409);
    return { tariffId: tariff?.id??null, currency:tariff?.currency??org.default_currency,
      source:tariff?selected?'CONNECTOR_OR_EVSE_OR_STATION':'ORGANIZATION_TARIFF':
        settings.chargingRateSource,components,supplierName:org.legal_name??org.name };
  }
  async capture(tx: Tx, input: {
    sessionId:string;organizationId:string;stationId:string;evseId:string;
    connectorId:string;at:Date;
  }): Promise<void> {
    const price=await this.resolve(tx,input);
    await tx.sessionTariffSnapshot.create({data:{
      charging_session_id:input.sessionId,organization_id:input.organizationId,
      tariff_id:price.tariffId,currency:price.currency,
      calculated_at:input.at,snapshot:{
        version:1,source:price.source,legal:{supplierName:price.supplierName},
        components:price.components,
      } as Prisma.InputJsonValue,
    }});
  }
}
