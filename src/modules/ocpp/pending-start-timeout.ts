/** A charger-reported value, not an assumed CSMS or mobile-app timeout. */
export interface ConnectionTimeoutEvidence {
  seconds: number;
  verifiedAt: string;
}

export function reportedConnectionTimeout(version: string, response: unknown): number | null {
  const value = version === '1.6J'
    ? (response as {configurationKey?:Array<{key?:string;value?:string}>})
      ?.configurationKey?.find(item=>item.key==='ConnectionTimeOut')?.value
    : (response as {getVariableResult?:Array<{attributeStatus?:string;
        attributeValue?:string;component?:{name?:string};variable?:{name?:string}}>})
      ?.getVariableResult?.find(item=>item.attributeStatus==='Accepted' &&
        item.component?.name==='TxCtrlr' &&
        item.variable?.name==='EVConnectionTimeout')?.attributeValue;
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
