import { createHash } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';

/** Audit OCPP input without retaining customer credentials or payment secrets.
 * The integrity digest allows exact-message replay comparison without keeping
 * idTag/idToken in the protected audit JSON.
 */
export function sanitizedOcppAudit(raw: unknown): Prisma.InputJsonValue {
  const digest=createHash('sha256').update(JSON.stringify(raw)).digest('hex');
  const redact=(value:unknown):unknown=>{
    if (Array.isArray(value)) return value.map(redact);
    if (!value || typeof value!=='object') return value;
    return Object.fromEntries(Object.entries(value).map(([k,v])=>[
      k, /^(?:idtag|idtoken|authorization|password|secret|token|pin)$/i.test(k)
        ? '[REDACTED]' : redact(v),
    ]));
  };
  return {fingerprint:digest,frame:redact(raw)} as Prisma.InputJsonValue;
}
