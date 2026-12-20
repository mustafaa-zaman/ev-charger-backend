// Pure, protocol-specific physical meter evidence extraction.
// Call only after OCPP schema validation; never infer physical charging from a command ACK.
import { Prisma } from '../../generated/prisma/client.js';
export class InvalidMeterEvidenceError extends Error {}
export const MAX_METER_CLOCK_SKEW_MS=5*60*1000;

/** Receipt time is deliberately irrelevant: offline evidence can arrive later. */
export function boundarySampleWithinEvent(sampleAt:Date,eventAt:Date,
  now=Date.now()):boolean{
  const sample=sampleAt.getTime(),event=eventAt.getTime();
  return Number.isFinite(sample) && Number.isFinite(event) &&
    sample<=now+MAX_METER_CLOCK_SKEW_MS &&
    Math.abs(sample-event)<=MAX_METER_CLOCK_SKEW_MS;
}

export function boundarySamplesChronological(openingAt:Date,closingAt:Date):boolean{
  return Number.isFinite(openingAt.getTime()) &&
    Number.isFinite(closingAt.getTime()) && closingAt>=openingAt;
}

export interface PhysicalMeterSample {
  reportedAt: Date;
  meterWh: Prisma.Decimal;
  context?: string;
  phase?: string;
  location?: string;
}

export interface VerifiedTelemetrySample {
  reportedAt: Date;
  measurand: 'Power.Active.Import' | 'Voltage' | 'Current.Import';
  value: Prisma.Decimal;
  unit: 'W' | 'V' | 'A';
  context?: string;
  phase?: string;
  location?: string;
}

export interface TransactionEvent201Evidence {
  transactionId: string;
  sequenceNumber: number;
  eventType: 'Started' | 'Updated' | 'Ended';
  triggerReason: string;
  remoteStartId?: number;
  evseNumericId?: number;
  connectorNumber?: number;
  samples: PhysicalMeterSample[];
  telemetry: VerifiedTelemetrySample[];
}

/** Only explicit cumulative transaction-boundary registers can price a session. */
function explicitTransactionBoundary(samples: PhysicalMeterSample[],
  eventType: 'Started' | 'Ended',eventAt?:Date): PhysicalMeterSample | undefined {
  const context = eventType === 'Started' ? 'Transaction.Begin' : 'Transaction.End';
  const matching = samples.filter(sample => sample.context === context);
  if (!matching.length) return undefined;
  const first = matching[0]!;
  if(eventAt && !boundarySampleWithinEvent(first.reportedAt,eventAt)){
    throw new InvalidMeterEvidenceError('Transaction boundary timestamp is inconsistent');
  }
  if (matching.some(sample => !sample.meterWh.eq(first.meterWh) ||
      sample.reportedAt.getTime() !== first.reportedAt.getTime() ||
      (sample.location ?? 'Outlet') !== (first.location ?? 'Outlet'))) {
    throw new InvalidMeterEvidenceError('Conflicting transaction boundary registers');
  }
  return first;
}

export function transactionBoundary201(samples:PhysicalMeterSample[],
  eventType:'Started'|'Ended',eventAt?:Date):PhysicalMeterSample|undefined {
  return explicitTransactionBoundary(samples,eventType,eventAt);
}

/** OCPP 1.6's integer Wh field can carry the whole-Wh part of a more
 * precise boundary supplied in transactionData. Never round a sample to
 * manufacture a matching boundary. */
export function preciseBoundary16(samples:PhysicalMeterSample[],eventType:'Started'|'Ended',
  eventAt:Date,wholeWh:string):PhysicalMeterSample|undefined {
  const precise=explicitTransactionBoundary(samples,eventType,eventAt);
  if(!precise)return undefined;
  if(precise.meterWh.floor().eq(wholeWh))return precise;
  // meterStop is the required Wh register at the end of the transaction. A closing
  // sample below it is kept as evidence, and the integer register is billed.
  if(eventType==='Ended'?precise.meterWh.lt(wholeWh):precise.meterWh.gt(wholeWh))return undefined;
  throw new InvalidMeterEvidenceError('Embedded boundary conflicts with OCPP 1.6 whole Wh');
}

function reportedAt(value: string): Date {
  const parsed = new Date(value);
  if (!value || !Number.isFinite(parsed.getTime())) {
    throw new InvalidMeterEvidenceError('Invalid meter sample timestamp');
  }
  return parsed;
}

// Reject negative, non-finite, and sub-Wh readings rather than silently rounding.
export function energyWh(value: string, unit: string = 'Wh', multiplier = 0): Prisma.Decimal {
  if (unit !== 'Wh' && unit !== 'kWh') {
    throw new InvalidMeterEvidenceError('Unsupported energy unit');
  }
  if (!Number.isInteger(multiplier) || multiplier < -12 || multiplier > 12) {
    throw new InvalidMeterEvidenceError('Unsupported unit multiplier');
  }
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) {
    throw new InvalidMeterEvidenceError('Invalid cumulative energy reading');
  }
  const wh=new Prisma.Decimal(value).mul(new Prisma.Decimal(10).pow(multiplier))
    .mul(unit==='kWh'?1000:1);
  // The session register is decimal(20,6). Finer raw readings need explicit
  // reconciliation and must not be rounded into a billing register.
  if (wh.decimalPlaces()>6) {
    throw new InvalidMeterEvidenceError('Energy register exceeds fractional storage precision');
  }
  if (wh.gte('100000000000000')) {
    throw new InvalidMeterEvidenceError('Energy register exceeds storage precision');
  }
  return wh;
}

interface SampledValue {
  value: string | number;
  format?: 'Raw'|'SignedData';
  measurand?: string;
  context?: string;
  phase?: string;
  location?: string;
  unit?: string;
  unitOfMeasure?: { unit?: string; multiplier?: number };
}

const instantaneousUnits: Record<VerifiedTelemetrySample['measurand'],
  {unit:VerifiedTelemetrySample['unit'];accepted:string[]}> = {
  'Power.Active.Import':{unit:'W',accepted:['W','kW']},
  Voltage:{unit:'V',accepted:['V','kV']},
  'Current.Import':{unit:'A',accepted:['A','kA']},
};

function instantaneousReading(sample:SampledValue,version:'1.6J'|'2.0.1'):
  Omit<VerifiedTelemetrySample,'reportedAt'>|undefined {
  const measurand=sample.measurand as VerifiedTelemetrySample['measurand']|undefined;
  if(!measurand || !(measurand in instantaneousUnits))return undefined;
  const definition=instantaneousUnits[measurand];
  if(version==='1.6J'&&typeof sample.value!=='string')
    throw new InvalidMeterEvidenceError('OCPP 1.6 electrical value must be a string');
  if(version==='2.0.1'&&(typeof sample.value!=='number'||
      !Number.isFinite(sample.value)||sample.value<0))
    throw new InvalidMeterEvidenceError('OCPP 2.0.1 electrical value must be finite and non-negative');
  if(version==='1.6J' && !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(String(sample.value)))
    throw new InvalidMeterEvidenceError('OCPP 1.6 electrical value must be numeric');
  const unit=sample.unitOfMeasure?.unit??sample.unit??definition.unit;
  if(!definition.accepted.includes(unit))throw new InvalidMeterEvidenceError(
    `Unsupported ${measurand} unit`);
  const multiplier=version==='2.0.1' ? sample.unitOfMeasure?.multiplier ?? 0 :
    unit==='kW'||unit==='kV'||unit==='kA'?3:0;
  if(!Number.isInteger(multiplier)||multiplier<-12||multiplier>12)
    throw new InvalidMeterEvidenceError('Unsupported electrical unit multiplier');
  const unitScale=version==='2.0.1' &&
    (unit==='kW'||unit==='kV'||unit==='kA') ? 1000 : 1;
  const value=new Prisma.Decimal(String(sample.value))
    .mul(new Prisma.Decimal(unitScale)).mul(new Prisma.Decimal(10).pow(multiplier));
  if(value.decimalPlaces()>8||value.gte('100000000000000'))
    throw new InvalidMeterEvidenceError('Electrical reading exceeds storage precision');
  return {measurand,value,unit:definition.unit,
    ...(sample.context!==undefined?{context:sample.context}:{}),
    ...(sample.phase!==undefined?{phase:sample.phase}:{}),
    ...(sample.location!==undefined?{location:sample.location}:{})};
}

function normalizedSamples(item:{timestamp:string;sampledValue:SampledValue[]},
  version:'1.6J'|'2.0.1'):
  {energy?:PhysicalMeterSample;telemetry:VerifiedTelemetrySample[]} {
  const measuredAt=reportedAt(item.timestamp);
  // OCPP 1.6 SignedData is a JSON signature envelope. Its validation belongs
  // to the audit path and should never be interpreted as a numeric reading.
  const rawSamples=version==='1.6J' ? item.sampledValue.filter(sample=>sample.format!=='SignedData') : item.sampledValue;
  const energy=cumulativeReading(rawSamples,version);
  const telemetry=[] as VerifiedTelemetrySample[];
  for(const sample of rawSamples){
    try{
      const reading=instantaneousReading(sample,version);
      if(reading)telemetry.push({reportedAt:measuredAt,...reading});
    }catch(error){
      // Electrical telemetry is optional. Preserve the authenticated frame
      // and any strict cumulative energy evidence for lifecycle/billing.
      if(!(error instanceof InvalidMeterEvidenceError))throw error;
    }
  }
  return {energy:energy?{reportedAt:measuredAt,...energy}:undefined,telemetry};
}

function cumulativeReading(samples: SampledValue[], version: '1.6J' | '2.0.1'):
  {meterWh: Prisma.Decimal; context?: string; phase?: string; location?: string} | undefined {
  const candidates = samples.filter((sample) =>
    (sample.measurand ?? 'Energy.Active.Import.Register') === 'Energy.Active.Import.Register' &&
    sample.phase === undefined);
  if (candidates.length === 0) return undefined;
  // Location defaults to Outlet in both protocols. A simultaneous Inlet or
  // Cable sample is independent evidence, not another billing register.
  const outlets=candidates.filter(sample=>sample.location===undefined || sample.location==='Outlet');
  const selected=outlets.length===1?outlets[0]:
    outlets.length===0&&candidates.length===1?candidates[0]:undefined;
  if (outlets.length>1) {
    throw new InvalidMeterEvidenceError('Ambiguous cumulative import readings');
  }
  if(!selected)return undefined;
  const sample = selected;
  const unit = version === '1.6J' ? (sample.unit ?? 'Wh') : (sample.unitOfMeasure?.unit ?? 'Wh');
  if (version === '1.6J' && typeof sample.value !== 'string') {
    throw new InvalidMeterEvidenceError('OCPP 1.6 energy value must be a string');
  }
  if (version === '2.0.1' && (typeof sample.value !== 'number' ||
      !Number.isFinite(sample.value) || sample.value < 0)) {
    throw new InvalidMeterEvidenceError('OCPP 2.0.1 energy value must be a finite number');
  }
  const meterWh = energyWh(String(sample.value), unit,
    version === '2.0.1' ? sample.unitOfMeasure?.multiplier ?? 0 : 0);
  return { meterWh,
    ...(sample.context !== undefined ? {context:sample.context}:{}),
    ...(sample.phase !== undefined ? {phase:sample.phase}:{}),
    ...(sample.location !== undefined ? {location:sample.location}:{}) };
}

export function normalizeMeterValues16(payload: {
  connectorId: number;
  transactionId?: number;
  meterValue: { timestamp: string; sampledValue: SampledValue[] }[];
}): { connectorNumber: number; transactionId?: string; samples: PhysicalMeterSample[];
  telemetry: VerifiedTelemetrySample[] } {
  validateMeterValues16Envelope(payload);
  const samples: PhysicalMeterSample[] = [], telemetry:VerifiedTelemetrySample[]=[];
  for (const item of payload.meterValue) {
    const normalized=normalizedSamples(item,'1.6J');
    if(normalized.energy)samples.push(normalized.energy);
    telemetry.push(...normalized.telemetry);
  }
  return { connectorNumber: payload.connectorId,
    ...(payload.transactionId !== undefined ? { transactionId: String(payload.transactionId) } : {}),
    samples,telemetry };
}

/** Identity checks shared with the -1 (unknown transaction) path. */
export function validateMeterValues16Envelope(payload:Parameters<typeof normalizeMeterValues16>[0]):void {
  if (!Number.isInteger(payload.connectorId) || payload.connectorId < 0) {
    throw new InvalidMeterEvidenceError('Invalid connector identity');
  }
  if (payload.transactionId !== undefined &&
      (!Number.isSafeInteger(payload.transactionId) ||
        (payload.transactionId < 1 && payload.transactionId !== -1))) {
    throw new InvalidMeterEvidenceError('Invalid protocol transaction ID');
  }
}

export function normalizeTransactionEvent201(payload: {
  eventType: 'Started' | 'Updated' | 'Ended';
  timestamp: string;
  triggerReason: string;
  seqNo: number;
  transactionInfo: { transactionId: string; remoteStartId?: number };
  evse?: { id: number; connectorId?: number };
  meterValue?: { timestamp: string; sampledValue: SampledValue[] }[];
}): TransactionEvent201Evidence {
  reportedAt(payload.timestamp);
  if (!payload.transactionInfo?.transactionId ||
      !Number.isSafeInteger(payload.seqNo) || payload.seqNo < 0 ||
      (payload.evse && (!Number.isInteger(payload.evse.id) || payload.evse.id < 1 ||
        (payload.evse.connectorId !== undefined &&
          (!Number.isInteger(payload.evse.connectorId) || payload.evse.connectorId < 1))))) {
    throw new InvalidMeterEvidenceError('Invalid transaction identity or sequence');
  }
  const samples: PhysicalMeterSample[] = [], telemetry:VerifiedTelemetrySample[]=[];
  for (const item of payload.meterValue ?? []) {
    const normalized=normalizedSamples(item,'2.0.1');
    if(normalized.energy)samples.push(normalized.energy);
    telemetry.push(...normalized.telemetry);
  }
  return {
    transactionId: payload.transactionInfo.transactionId,
    sequenceNumber: payload.seqNo,
    eventType: payload.eventType,
    triggerReason: payload.triggerReason,
    ...(payload.transactionInfo.remoteStartId !== undefined ?
      {remoteStartId:payload.transactionInfo.remoteStartId}:{}),
    ...(payload.evse ? { evseNumericId: payload.evse.id,
      ...(payload.evse.connectorId !== undefined ? { connectorNumber: payload.evse.connectorId } : {}) } : {}),
    samples,telemetry,
  };
}

export function normalizeMeterValues201(payload: {
  evseId:number;
  meterValue:{timestamp:string;sampledValue:SampledValue[]}[];
}):{evseNumericId:number;samples:PhysicalMeterSample[];
  telemetry:VerifiedTelemetrySample[]}{
  if(!Number.isInteger(payload.evseId)||payload.evseId<0) {
    throw new InvalidMeterEvidenceError('Invalid 2.0.1 EVSE telemetry target');
  }
  const samples:PhysicalMeterSample[]=[],telemetry:VerifiedTelemetrySample[]=[];
  for(const item of payload.meterValue){
    const normalized=normalizedSamples(item,'2.0.1');
    if(normalized.energy)samples.push(normalized.energy);
    telemetry.push(...normalized.telemetry);
  }
  return {evseNumericId:payload.evseId,samples,telemetry};
}

/** Register location of a persisted meter row, read from its raw frame. `null`
 * means the frame holds conflicting locations; `undefined` means the frame
 * cannot tell (older records), which must not invalidate the reading. */
export function rawSampleLocation(payload:unknown,protocol:string,transactionId:string|null,
  row:{measured_at:Date;value:Prisma.Decimal;context:string|null}):string|null|undefined{
  const frame=(payload as {frame?:{connectorId?:number;transactionId?:number;
    transactionInfo?:{transactionId?:string};meterValue?:unknown[]}}|undefined)?.frame;
  if(!Array.isArray(frame?.meterValue))return undefined;
  const legacy=protocol==='1.6J'||protocol==='OCPP_1_6J';
  const frameTransaction=legacy?String(frame.transactionId):frame.transactionInfo?.transactionId;
  if(frameTransaction!==transactionId)return undefined;
  try{
    const samples=legacy?
      normalizeMeterValues16({connectorId:frame.connectorId??0,transactionId:frame.transactionId,
        meterValue:frame.meterValue as Parameters<typeof normalizeMeterValues16>[0]['meterValue']}).samples:
      normalizeMeterValues201({evseId:0,
        meterValue:frame.meterValue as Parameters<typeof normalizeMeterValues201>[0]['meterValue']}).samples;
    const locations=new Set(samples.filter(sample=>sample.reportedAt.getTime()===row.measured_at.getTime()&&
      sample.meterWh.eq(row.value)&&(sample.context??null)===row.context)
      .map(sample=>sample.location??'Outlet'));
    return locations.size>1?null:[...locations][0];
  }catch{return undefined;}
}
