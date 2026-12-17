import { sameVariableTarget201, type VariableTarget201 } from './ocpp-variable-target.js';

/** A charger-reported value, not an assumed CSMS or mobile-app timeout. */
export interface ConnectionTimeoutEvidence {
  seconds: number;
  verifiedAt: string;
}

export function reportedConnectionTimeout(version: string, response: unknown): number | null {
  let value:unknown;
  if(version==='1.6J'){
    const data=response as {configurationKey?:Array<{key?:string;value?:string}>;
      unknownKey?:string[]}|null;
    const items=data?.configurationKey;
    if(!Array.isArray(items)||items.length!==1||items[0]?.key!=='ConnectionTimeOut'||
        data?.unknownKey?.some(key=>key==='ConnectionTimeOut'))return null;
    value=items[0].value;
  }else if(version==='2.0.1'){
    const data=response as {getVariableResult?:Array<VariableTarget201&{
      attributeStatus?:string;attributeValue?:string}>}|null;
    const items=data?.getVariableResult;
    const expected:VariableTarget201={component:{name:'TxCtrlr'},
      variable:{name:'EVConnectionTimeout'},attributeType:'Actual'};
    if(!Array.isArray(items)||items.length!==1||!items[0]||
        !sameVariableTarget201(expected,items[0])||
        items[0].attributeStatus!=='Accepted')return null;
    value=items[0].attributeValue;
  }else return null;
  if (typeof value!=='string' || !/^[1-9]\d{0,5}$/.test(value)) return null;
  const seconds=Number(value);
  return Number.isSafeInteger(seconds) && seconds<=86_400 ? seconds : null;
}

export function connectionTimeoutEvidence(config: unknown,
  connectedAt: Date | null): ConnectionTimeoutEvidence | null {
  const item=(config as {ocppConnectionTimeout?:unknown}|null)?.ocppConnectionTimeout as
    Partial<ConnectionTimeoutEvidence>|undefined;
  if(!item || !Number.isSafeInteger(item.seconds) || item.seconds!<1 ||
      item.seconds!>86_400 || typeof item.verifiedAt!=='string')return null;
  const verifiedAt=new Date(item.verifiedAt);
  if(!Number.isFinite(verifiedAt.getTime()) || !connectedAt ||
      verifiedAt<connectedAt)return null;
  return {seconds:item.seconds!,verifiedAt:item.verifiedAt};
}

export function connectionTimeoutMatches(config: unknown, connectedAt: Date | null,
  seconds: unknown, verifiedAt: unknown): boolean {
  const evidence=connectionTimeoutEvidence(config,connectedAt);
  return !!evidence && evidence.seconds===seconds && evidence.verifiedAt===verifiedAt;
}

export function pendingStartDeadline(sentAt: Date | null,
  timeoutSeconds: number | null): Date | null {
  return sentAt && timeoutSeconds && Number.isSafeInteger(timeoutSeconds) &&
    timeoutSeconds>0 && timeoutSeconds<=86_400 ?
    new Date(sentAt.getTime()+timeoutSeconds*1000) : null;
}
