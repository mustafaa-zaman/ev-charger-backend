import { createHash } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { env } from '../../config/env.js';
import { loadOcmfTrust, signedMeterSignatureResults, signedMeterTransactionBinding,
  type SignedMeterSession } from './ocmf-signature.js';

const meterTrust=loadOcmfTrust(env.OCPP_OCMF_TRUST);

export const bindSignedMeterAudit=(raw:unknown,deviceId:string,session:SignedMeterSession)=>
  signedMeterTransactionBinding(raw,deviceId,meterTrust,session);

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0)
    .map(([key,item])=>[key,canonical(item)]));
}

export function canonicalOcppFingerprint(raw: unknown): string {
  return createHash('sha256').update(JSON.stringify(canonical(raw))).digest('hex');
}

/** Audit OCPP input without retaining customer credentials or payment secrets.
 * The integrity digest allows exact-message replay comparison without keeping
 * idTag/idToken in the protected audit JSON.
 */
export function sanitizedOcppAudit(raw: unknown, meteringDeviceId?:string): Prisma.InputJsonValue {
  const digest=createHash('sha256').update(JSON.stringify(raw)).digest('hex');
  const redact=(value:unknown):unknown=>{
    if (Array.isArray(value)) return value.map(redact);
    if (!value || typeof value!=='object') return value;
    return Object.fromEntries(Object.entries(value).map(([k,v])=>[
      k, /^(?:idtag|idtoken|authorization|password|secret|token|pin)$/i.test(k)
        ? '[REDACTED]' : redact(v),
    ]));
  };
  const token=(raw as {idToken?:unknown})?.idToken;
  const credential=token && typeof token==='object' &&
    typeof (token as {idToken?:unknown}).idToken==='string' &&
    typeof (token as {type?:unknown}).type==='string' ?
    {tokenHash:createHash('sha256').update((token as {idToken:string}).idToken).digest('hex'),
      tokenType:(token as {type:string}).type} : undefined;
  const signedMeterSignatures=meteringDeviceId?signedMeterSignatureResults(raw,meteringDeviceId,meterTrust):[];
  return {fingerprint:digest,canonicalFingerprint:canonicalOcppFingerprint(raw),
    ...(credential?{credential}:{}),
    ...(signedMeterSignatures.length?{signedMeterSignatures}:{}),
    frame:redact(raw)} as Prisma.InputJsonValue;
}
