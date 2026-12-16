import { createPublicKey, timingSafeEqual, verify, type KeyObject } from 'node:crypto';

const methods: ReadonlyMap<string,string> = new Map([
  ['ECDSA-secp192k1-SHA256','secp192k1'], ['ECDSA-secp256k1-SHA256','secp256k1'],
  ['ECDSA-secp192r1-SHA256','prime192v1'], ['ECDSA-secp256r1-SHA256','prime256v1'],
  ['ECDSA-brainpool256r1-SHA256','brainpoolP256r1'], ['ECDSA-secp384r1-SHA256','secp384r1'],
  ['ECDSA-brainpool384r1-SHA256','brainpoolP384r1'],
]);
const defaultMethod = 'ECDSA-secp256r1-SHA256';
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
type Trust = ReadonlyMap<string, KeyObject>;
type Result = 'SIGNATURE_VERIFIED'|'INVALID_SIGNATURE'|'INVALID_ENVELOPE'|
  'METER_KEY_NOT_TRUSTED'|'UNSUPPORTED_FORMAT'|'UNSUPPORTED_METHOD'|'CARRIED_KEY_MISMATCH';

function base64(value: unknown): Buffer {
  if (typeof value !== 'string' || value.length > 2500 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value))
    throw new Error('Invalid base64');
  const decoded = Buffer.from(value,'base64');
  if (decoded.toString('base64') !== value) throw new Error('Invalid base64');
  return decoded;
}

function hex(value: unknown): Buffer {
  if (typeof value !== 'string' || !/^(?:[a-f0-9]{2})+$/i.test(value)) throw new Error('Invalid hex');
  return Buffer.from(value,'hex');
}

function object(value: unknown): Record<string,unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected an object');
  return value as Record<string,unknown>;
}

/** Public keys are provisioned out of band and bound to an inventory device
 * and meter serial. Charger-provided keys are never trust anchors. */
export function loadOcmfTrust(config: string|undefined): Trust {
  const keys = new Map<string,KeyObject>();
  if (!config) return keys;
  try {
    const entries: unknown = JSON.parse(config);
    if (!Array.isArray(entries)) throw new Error('Invalid meter key entries');
    for (const entry of entries) {
      const {deviceId,meterSerial,publicKeySpkiBase64} = object(entry);
      if (typeof deviceId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(deviceId) ||
          typeof meterSerial !== 'string' || !meterSerial || meterSerial.length>128)
        throw new Error('Invalid meter identity');
      const id = JSON.stringify([deviceId,meterSerial]);
      const key = createPublicKey({key:base64(publicKeySpkiBase64),format:'der',type:'spki'});
      if (keys.has(id) || key.asymmetricKeyType !== 'ec' ||
          !Array.from(methods.values()).includes(key.asymmetricKeyDetails?.namedCurve ?? ''))
        throw new Error('Invalid meter key');
      keys.set(id,key);
    }
  } catch {
    throw new Error('Invalid OCPP_OCMF_TRUST configuration');
  }
  return keys;
}

function carriedKeyMatches(supplied: string, anchor: KeyObject): boolean {
  const encoded = /^oca:(base16|base64):asn1:(.+)$/.exec(utf8.decode(base64(supplied)));
  if (!encoded) return false;
  const key = createPublicKey({ format:'der',type:'spki',key:encoded[1]==='base16'
    ? hex(encoded[2]!.replace(/^0x/i,'').replace(/[^a-f0-9]/gi,'')) : base64(encoded[2]) });
  const expected = anchor.export({format:'der',type:'spki'});
  const received = key.export({format:'der',type:'spki'});
  return expected.length===received.length && timingSafeEqual(expected,received);
}

function verifyEnvelope(value: unknown,deviceId:string,trust:Trust):Result {
  try {
    const {signedMeterData,signingMethod,encodingMethod,publicKey} = object(value);
    if (encodingMethod!=='OCMF') return typeof encodingMethod==='string'
      ? 'UNSUPPORTED_FORMAT':'INVALID_ENVELOPE';
    if (typeof signingMethod!=='string' || typeof publicKey!=='string') return 'INVALID_ENVELOPE';
    const decoded = utf8.decode(base64(signedMeterData));
    // Split at the last pipe. User or meter strings can contain pipes, and
    // signing covers the original UTF-8 JSON bytes including whitespace.
    const separator = decoded.lastIndexOf('|');
    if (!decoded.startsWith('OCMF|') || separator<=5) return 'INVALID_ENVELOPE';
    const payload = decoded.slice(5,separator);
    const meter = object(JSON.parse(payload));
    const {SA,SE,SM,SD} = object(JSON.parse(decoded.slice(separator+1)));
    const serial = meter.MS ?? meter.GS;
    if (typeof serial!=='string' || !serial || serial.length>128 ||
        !Array.isArray(meter.RD) || !meter.RD.length || (SA!==undefined && typeof SA!=='string'))
      return 'INVALID_ENVELOPE';
    if (typeof SA==='string' && signingMethod && SA!==signingMethod) return 'INVALID_ENVELOPE';
    const curve = methods.get(typeof SA==='string' ? SA : signingMethod || defaultMethod);
    if (!curve || (SM!==undefined && SM!=='application/x-der') ||
        (SE!==undefined && SE!=='hex' && SE!=='base64')) return 'UNSUPPORTED_METHOD';
    const signature = SE==='base64' ? base64(SD) : hex(SD);
    if (signature.length > 110) return 'INVALID_ENVELOPE';
    const anchor = trust.get(JSON.stringify([deviceId,serial]));
    if (!anchor) return 'METER_KEY_NOT_TRUSTED';
    if (anchor.asymmetricKeyDetails?.namedCurve!==curve) return 'INVALID_SIGNATURE';
    if (publicKey && !carriedKeyMatches(publicKey,anchor)) return 'CARRIED_KEY_MISMATCH';
    return verify('sha256',Buffer.from(payload,'utf8'),anchor,signature)
      ? 'SIGNATURE_VERIFIED' : 'INVALID_SIGNATURE';
  } catch {
    return 'INVALID_ENVELOPE';
  }
}

/** A signature result authenticates the envelope bytes, independently of the
 * charging transaction, numeric billable samples, and metrology compliance. */
export function signedMeterSignatureResults(raw:unknown,deviceId:string,trust:Trust) {
  const frame = raw as {meterValue?:unknown;transactionData?:unknown}|null;
  const meterValues = frame?.meterValue ?? frame?.transactionData;
  if (!Array.isArray(meterValues)) return [];
  const results: Array<{meterIndex:number;sampleIndex:number;status:Result}> = [];
  for (const [meterIndex,meter] of meterValues.entries()) {
    const samples = (meter as {sampledValue?:unknown}|null)?.sampledValue;
    if (!Array.isArray(samples)) continue;
    for (const [sampleIndex,sample] of samples.entries()) {
      const item = sample as {signedMeterValue?:unknown;format?:unknown;value?:unknown}|null;
      if (!item) continue;
      let envelope = item.signedMeterValue;
      if (item.format==='SignedData') {
        try { envelope = typeof item.value==='string' ? JSON.parse(item.value) : null; }
        catch { envelope = null; }
      }
      if (envelope!==undefined) results.push({meterIndex,sampleIndex,status:verifyEnvelope(envelope,deviceId,trust)});
    }
  }
  return results;
}
