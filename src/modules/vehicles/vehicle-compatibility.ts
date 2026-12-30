import { sameConnectorStandard } from '../../common/connector-standard.js';

// Vehicle connectors are user-declared. A selected vehicle is eligible only
// when at least one declaration matches the actual charger connector.
export function vehicleConnectorMatches(
  declared: readonly {connector_standard:string;charging_type:string}[],
  port: {connector_standard:string;power_type:string},
): boolean {
  return declared.some((item) =>
    sameConnectorStandard(item.connector_standard,port.connector_standard) &&
    (item.charging_type==='DC' ? port.power_type==='DC' :
      item.charging_type==='AC' && port.power_type.startsWith('AC')));
}
