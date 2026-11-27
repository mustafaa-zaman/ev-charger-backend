import { Prisma } from '../../generated/prisma/client.js';
import { Injectable } from '@nestjs/common';
import type { Prisma as PrismaType } from '../../generated/prisma/client.js';

type Tx = PrismaType.TransactionClient;

/**
 * Immutable per-session commercial pricing. This does not charge a card or
 * debit a wallet. Zero tax is an explicitly temporary business configuration.
 */
@Injectable()
export class ChargingTariffSnapshotService {
  async capture(tx: Tx, input: {
    sessionId:string;organizationId:string;stationId:string;evseId:string;
    connectorId:string;at:Date;
  }): Promise<void> {
    const org=await tx.organization.findUnique({
      where:{id:input.organizationId},select:{name:true,legal_name:true,default_currency:true},
    });
    if (!org) throw new Error('Organization currency missing for session tariff');
    const assignments=await tx.tariffAssignment.findMany({where:{
      organization_id:input.organizationId,
      AND:[
        {OR:[{connector_id:input.connectorId},{evse_id:input.evseId},
          {station_id:input.stationId},{AND:[{connector_id:null},{evse_id:null},
            {station_id:null}]}]},
        {OR:[{valid_from:null},{valid_from:{lte:input.at}}]},
        {OR:[{valid_to:null},{valid_to:{gt:input.at}}]},
      ],
      tariff:{status:'ACTIVE',OR:[{valid_from:null},{valid_from:{lte:input.at}}],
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
        a.station_id===input.stationId) ??
      assignments.find(a=>!a.connector_id&&!a.evse_id&&!a.station_id);
    let components: Array<Record<string,unknown>>=[];
    let currency=org.default_currency, tariffId: string|undefined;
    if (selected) {
      tariffId=selected.tariff_id;
      currency=selected.tariff.currency;
      for (const element of selected.tariff.tariff_elements) {
        const restrictions=element.restrictions as Record<string,unknown>;
        if (Object.keys(restrictions).length) {
          throw new Error('Restricted tariffs require an explicit pricing adapter');
        }
        for (const p of element.tariff_price_components) {
          const common={pricePerUnit:p.price_per_unit.toFixed(6),
            taxRateFraction:'0',taxInclusive:false};
          if (p.component_type==='ENERGY' && p.unit==='KWH') {
            components.push({type:'ENERGY',unit:'KWH',
              stepSizeWh:p.step_size, ...common});
          } else if (p.component_type==='TIME' && p.unit==='MINUTE') {
            components.push({type:'TIME',unit:'MINUTE',
              stepSizeSeconds:p.step_size,...common});
          } else if (p.component_type==='FLAT' && p.unit==='SESSION') {
            components.push({type:'FLAT',unit:'SESSION',...common});
          } else throw new Error('Unsupported configured tariff component');
        }
      }
      if (!components.length) throw new Error('Assigned tariff has no supported prices');
    } else {
      const fallback=process.env.CHARGING_DEFAULT_RATE_PER_KWH ?? '10.000000';
      if (!/^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(fallback) ||
          new Prisma.Decimal(fallback).lte(0)) {
        throw new Error('Invalid temporary charging rate');
      }
      components=[{type:'ENERGY',unit:'KWH',stepSizeWh:1,
        pricePerUnit:new Prisma.Decimal(fallback).toFixed(6),
        taxRateFraction:'0',taxInclusive:false}];
    }
    await tx.sessionTariffSnapshot.create({data:{
      charging_session_id:input.sessionId,organization_id:input.organizationId,
      ...(tariffId?{tariff_id:tariffId}:{}),currency,
      calculated_at:input.at,snapshot:{
        version:1,legal:{supplierName:org.legal_name??org.name},components,
      } as Prisma.InputJsonValue,
    }});
  }
}
