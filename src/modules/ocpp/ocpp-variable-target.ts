export type VariableTarget201={attributeType?:string;component:{name:string;instance?:string;
  evse?:{id:number;connectorId?:number}};variable:{name:string;instance?:string}};

/** OCPP 2.0.1 defaults an omitted attribute to Actual. Match the complete
 * target so a different instance, EVSE or attribute cannot authorize a read. */
export const sameVariableTarget201=(expected:VariableTarget201,reported:VariableTarget201):boolean=>{
  const sameText=(a:string|undefined,b:string|undefined)=>(a??'').toLowerCase()===(b??'').toLowerCase();
  return sameText(expected.attributeType??'Actual',reported.attributeType??'Actual')&&
    sameText(expected.component.name,reported.component.name)&&
    sameText(expected.component.instance,reported.component.instance)&&
    (expected.component.evse?.id??null)===(reported.component.evse?.id??null)&&
    (expected.component.evse?.connectorId??null)===(reported.component.evse?.connectorId??null)&&
    sameText(expected.variable.name,reported.variable.name)&&
    sameText(expected.variable.instance,reported.variable.instance);
};
