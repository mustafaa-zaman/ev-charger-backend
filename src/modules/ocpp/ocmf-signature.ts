import { energyWh } from './transaction-evidence.js';
import { createHash, createPublicKey, timingSafeEqual, verify, type KeyObject } from 'node:crypto';

const methods: ReadonlyMap<string,string> = new Map([
  ['ECDSA-secp192k1-SHA256','secp192k1'], ['ECDSA-secp256k1-SHA256','secp256k1'],
  ['ECDSA-secp192r1-SHA256','prime192v1'], ['ECDSA-secp256r1-SHA256','prime256v1'],
  ['ECDSA-brainpool256r1-SHA256','brainpoolP256r1'], ['ECDSA-secp384r1-SHA256','secp384r1'],
  ['ECDSA-brainpool384r1-SHA256','brainpoolP384r1'],
]);
const defaultMethod = 'ECDSA-secp256r1-SHA256';
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const signedDecimal=Symbol('signed OCMF decimal');
type Trust = ReadonlyMap<string, {key:KeyObject;connectorId?:string}>;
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
  const keys = new Map<string,{key:KeyObject;connectorId?:string}>();
  if (!config) return keys;
  try {
    const entries: unknown = JSON.parse(config);
    if (!Array.isArray(entries)) throw new Error('Invalid meter key entries');
    for (const entry of entries) {
      const {deviceId,meterSerial,publicKeySpkiBase64,connectorId} = object(entry);
      if (typeof deviceId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(deviceId) ||
          typeof meterSerial !== 'string' || !meterSerial || meterSerial.length>128 ||
          (connectorId!==undefined&&(typeof connectorId!=='string'||
            !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(connectorId))))
        throw new Error('Invalid meter identity');
      const id = JSON.stringify([deviceId,meterSerial]);
      const key = createPublicKey({key:base64(publicKeySpkiBase64),format:'der',type:'spki'});
      if (keys.has(id) || key.asymmetricKeyType !== 'ec' ||
          !Array.from(methods.values()).includes(key.asymmetricKeyDetails?.namedCurve ?? ''))
        throw new Error('Invalid meter key');
      keys.set(id,{key,connectorId});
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

function verifyEnvelope(value: unknown,deviceId:string,trust:Trust,
  verified?:(payload:Record<string,unknown>,connectorId?:string)=>void):Result {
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
    // OCMF registers are signed decimal tokens. JavaScript Number rounding
    // must not turn a mismatched signed register into an exact match.
    const meter = object(JSON.parse(payload,(key,value:unknown,source?:{source?:string})=>
      key==='RV'&&typeof value==='number'?{[signedDecimal]:source?.source}:value));
    const {SA,SE,SM,SD} = object(JSON.parse(decoded.slice(separator+1)));
    const serial = meter.MS;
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
    if (anchor.key.asymmetricKeyDetails?.namedCurve!==curve) return 'INVALID_SIGNATURE';
    if (publicKey && !carriedKeyMatches(publicKey,anchor.key)) return 'CARRIED_KEY_MISMATCH';
    if(!verify('sha256',Buffer.from(payload,'utf8'),anchor.key,signature))return 'INVALID_SIGNATURE';
    verified?.(meter,anchor.connectorId);
    return 'SIGNATURE_VERIFIED';
  } catch {
    return 'INVALID_ENVELOPE';
  }
}

function envelopes(raw:unknown) {
  const frame = raw as {meterValue?:unknown;transactionData?:unknown}|null;
  const meterValues = frame?.meterValue ?? frame?.transactionData;
  const found:Array<{meterIndex:number;sampleIndex:number;envelope:unknown}>=[];
  if (!Array.isArray(meterValues)) return found;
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
      if (envelope!==undefined) found.push({meterIndex,sampleIndex,envelope});
    }
  }
  return found;
}

export function hasSignedMeterEnvelopes(raw:unknown):boolean{return envelopes(raw).length>0;}

export function signedMeterSignatureResults(raw:unknown,deviceId:string,trust:Trust) {
  return envelopes(raw).map(({meterIndex,sampleIndex,envelope})=>({
    meterIndex,sampleIndex,status:verifyEnvelope(envelope,deviceId,trust),
  }));
}

export type SignedMeterSession = {connectorId:string;tokenHash:string|null;
  startedAt:Date;stoppedAt:Date;startWh:string;stopWh:string};
type Reading={serial:string;register:string;page:bigint;state:string;at:number;wh:string;
  record:string;ordinal:number};
const register='1-b:1.8.0';

/** Bind only authenticated import-register boundaries from the same certified
 * meter and authorized transaction. OCMF snapshots are never billed here. */
export function signedMeterTransactionBinding(raw:unknown,deviceId:string,trust:Trust,session:SignedMeterSession) {
  if(!session.tokenHash)return 'TRANSACTION_IDENTITY_UNVERIFIED';
  const readings:Reading[]=[];
  let invalidRegister=false;
  let invalidEnvelope=false;
  let identificationType:string|undefined;
  let formatVersion:string|undefined;
  let firstPage=true;
  for(const {envelope} of envelopes(raw)){
    const authenticated:Reading[]=[];
    let matchingTransaction=false;
    const record=createHash('sha256').update(JSON.stringify(envelope)).digest('hex');
    const outcome=verifyEnvelope(envelope,deviceId,trust,(payload,connectorId)=>{
      if(connectorId!==session.connectorId || payload.IS!==true || typeof payload.ID!=='string' ||
          createHash('sha256').update(payload.ID).digest('hex')!==session.tokenHash ||
          typeof payload.PG!=='string'||!/^T(?:0|[1-9][0-9]{0,19})$/.test(payload.PG))return;
      const type=payload.IT,version=payload.FV;
      if(typeof type!=='string'||!new Set(['ISO14443','ISO15693','EMAID','EVCCID',
        'EVCOID','ISO7812','CARD_TXN_NR','CENTRAL','CENTRAL_1','CENTRAL_2',
        'LOCAL','LOCAL_1','LOCAL_2','PHONE_NUMBER','KEY_CODE']).has(type)||
          version!==undefined&&(typeof version!=='string'||
            !/^(?:0\.[45]|1\.\d+)$/.test(version))||
          !firstPage&&(identificationType!==type||formatVersion!==version))return;
      firstPage=false;
      identificationType=type;
      formatVersion=version as string|undefined;
      matchingTransaction=true;
      let ri:unknown,ru:unknown,quality:unknown, state:unknown,errorFlags:unknown;
      for(const [ordinal,rawReading] of (payload.RD as unknown[]).entries()){
        const r=object(rawReading);
        ri=r.RI??ri;ru=r.RU??ru;quality=r.ST??quality;state=r.TX??state;errorFlags=r.EF??errorFlags;
        // Error-only records can precede the first import-register sample on
        // a signed page. A later good sample must not erase that evidence.
        if((r.EF!==undefined&&r.EF!=='')||
            (r.TX!==undefined&&!['B','C','E'].includes(String(r.TX)))){
          invalidRegister=true;continue;
        }
        if(ri!==register)continue;
        const decimal=(r.RV as {[signedDecimal]?:string}|undefined)?.[signedDecimal];
        if((ru!=='Wh'&&ru!=='kWh')||quality!=='G'||errorFlags&&errorFlags!==''||
            !['B','C','E'].includes(String(state))||!decimal||typeof r.TM!=='string'){
          invalidRegister=true;continue;
        }
        // Test the storage precision before arithmetic can round a long token.
        const fraction=decimal.split('.')[1]?.replace(/0+$/,'')??'';
        if(fraction.length>(ru==='Wh'?6:9)){
          invalidRegister=true;continue;
        }
        // Accept synchronized or relative-but-synchronized meter clock
        // samples with an explicit offset and the original OCMF precision.
        const time=/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}),(\d{3})([+-]\d{2})(\d{2}) [RS]$/.exec(r.TM);
        if(!time){invalidRegister=true;continue;}
        const at=Date.parse(time[1]+'.'+time[2]+time[3]+':'+time[4]);
        if(!Number.isFinite(at)){invalidRegister=true;continue;}
        authenticated.push({serial:payload.MS as string,register,page:BigInt(payload.PG.slice(1)),state:String(state),at,
          wh:energyWh(decimal,ru).toString(),record,ordinal});
      }
    });
    if(outcome==='SIGNATURE_VERIFIED'&&matchingTransaction&&authenticated.length)
      readings.push(...authenticated);
    else invalidEnvelope=true;
  }
  if(invalidRegister||invalidEnvelope)return 'SIGNED_BOUNDARIES_UNVERIFIED';
  const unique=readings.filter((reading,i)=>readings.findIndex(x=>x.serial===reading.serial&&
    x.state===reading.state&&x.page===reading.page&&x.at===reading.at&&x.wh===reading.wh&&
    x.record===reading.record&&x.ordinal===reading.ordinal)===i);
  // Pagination identifies one signed data set. Distinct authenticated records
  // cannot be stitched into one transaction by reusing the same page number.
  if(new Set(unique.map(r=>r.page.toString()+':'+r.record)).size!==
      new Set(unique.map(r=>r.page.toString())).size)return 'SIGNED_BOUNDARIES_UNVERIFIED';
  const ordered=unique.sort((x,y)=>x.page<y.page?-1:x.page>y.page?1:x.ordinal-y.ordinal);
  const pages=[...new Set(ordered.map(r=>r.page))];
  if(pages.some((page,index)=>index>0&&page!==pages[index-1]!+1n))
    return 'SIGNED_BOUNDARIES_UNVERIFIED';
  const start=ordered.filter(r=>r.state==='B'),end=ordered.filter(r=>r.state==='E');
  if(start.length!==1||end.length!==1)return 'SIGNED_BOUNDARIES_UNVERIFIED';
  const [b,e]=[start[0]!,end[0]!];
  if(ordered[0]!==b||ordered[ordered.length-1]!==e)
    return 'SIGNED_BOUNDARIES_UNVERIFIED';
  // Signed meter clocks can differ from the station clock and the closing
  // signature may follow the physical stop. Preserve order and bound skew.
  if(b.serial!==e.serial||b.register!==e.register||e.at<b.at||
      (e.page===b.page&&e.record!==b.record)||
      Math.abs(b.at-session.startedAt.getTime())>30_000||
      Math.abs(e.at-session.stoppedAt.getTime())>30_000||
      b.wh!==session.startWh||e.wh!==session.stopWh)
    return 'REGISTER_OR_TRANSACTION_MISMATCH';
  if(ordered.some((reading,index)=>reading.serial!==b.serial||
      reading.at<b.at||reading.at>e.at||
      index>0&&reading.at<ordered[index-1]!.at||
      index>0 &&
      energyWh(reading.wh).lt(energyWh(ordered[index-1]!.wh))))
    return 'REGISTER_OR_TRANSACTION_MISMATCH';
  return 'TRANSACTION_REGISTER_VERIFIED';
}
