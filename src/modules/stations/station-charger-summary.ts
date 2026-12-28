import type { Prisma } from '../../generated/prisma/client.js';

export const deviceStatus = (row: { connection_status: string; last_heartbeat_at: Date | null }) =>
  row.connection_status === 'CONNECTED' && row.last_heartbeat_at &&
  Date.now() - row.last_heartbeat_at.getTime() <= 5 * 60_000 ? 'CONNECTED' : 'UNKNOWN';
export const connectorStatus = (row: { current_status: string; last_status_at: Date | null }, fresh: boolean) =>
  fresh && row.last_status_at && Date.now() - row.last_status_at.getTime() <= 5 * 60_000
    ? row.current_status : 'UNKNOWN';

export const stationChargerSelect = {id:true,manufacturer:true,model:true,
  connection_status:true,last_heartbeat_at:true,
  evses:{select:{id:true,evse_numeric_id:true,status:true,
    connectors:{select:{id:true,connector_number:true,connector_standard:true,
      power_type:true,max_power_kw:true,current_status:true,last_status_at:true}}}},
} satisfies Prisma.ChargingDeviceSelect;

type StationCharger = Prisma.ChargingDeviceGetPayload<{select:typeof stationChargerSelect}>;
export function stationChargerSummaries(rows:StationCharger[]){
  return rows.map(d=>({id:d.id,manufacturer:d.manufacturer,model:d.model,
      connectionStatus:deviceStatus(d),
      evses:d.evses.map(e=>({id:e.id,evseNumericId:e.evse_numeric_id,
        status:deviceStatus(d)==='CONNECTED'?e.status:'UNKNOWN',
        connectors:e.connectors.map(c=>({id:c.id,connectorNumber:c.connector_number,
          standard:c.connector_standard,powerType:c.power_type,
          maxPowerKw:c.max_power_kw?.toFixed(4)??null,
          status:connectorStatus(c,deviceStatus(d)==='CONNECTED')}))}))}));
}
