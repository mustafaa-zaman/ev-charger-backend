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

export interface TransactionEvent201Evidence {
  transactionId: string;
  sequenceNumber: number;
  eventType: 'Started' | 'Updated' | 'Ended';
  triggerReason: string;
  remoteStartId?: number;
  evseNumericId?: number;
  connectorNumber?: number;
  samples: PhysicalMeterSample[];
}

/** Only explicit cumulative transaction-boundary registers can price a session. */
export function transactionBoundary201(samples: PhysicalMeterSample[],
  eventType: 'Started' | 'Ended',eventAt?:Date): PhysicalMeterSample | undefined {
  const context = eventType === 'Started' ? 'Transaction.Begin' : 'Transaction.End';
  const matching = samples.filter(sample => sample.context === context);
  if (!matching.length) return undefined;
  const first = matching[0]!;
  if(eventAt && !boundarySampleWithinEvent(first.reportedAt,eventAt)){
    throw new InvalidMeterEvidenceError('Transaction boundary timestamp is inconsistent');
  }
  if (matching.some(sample => !sample.meterWh.eq(first.meterWh) ||
      sample.reportedAt.getTime() !== first.reportedAt.getTime())) {
    throw new InvalidMeterEvidenceError('Conflicting transaction boundary registers');
  }
  return first;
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
  measurand?: string;
  context?: string;
  phase?: string;
  location?: string;
  unit?: string;
  unitOfMeasure?: { unit?: string; multiplier?: number };
}

function cumulativeReading(samples: SampledValue[], version: '1.6J' | '2.0.1'):
  {meterWh: Prisma.Decimal; context?: string; phase?: string; location?: string} | undefined {
  const candidates = samples.filter((sample) =>
    (sample.measurand ?? 'Energy.Active.Import.Register') === 'Energy.Active.Import.Register' &&
    sample.phase === undefined);
  if (candidates.length === 0) return undefined;
  if (candidates.length !== 1) {
    throw new InvalidMeterEvidenceError('Ambiguous cumulative import readings');
  }
  const sample = candidates[0]!;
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
}): { connectorNumber: number; transactionId?: string; samples: PhysicalMeterSample[] } {
  if (!Number.isInteger(payload.connectorId) || payload.connectorId < 0) {
    throw new InvalidMeterEvidenceError('Invalid connector identity');
  }
  if (payload.transactionId !== undefined &&
      (!Number.isSafeInteger(payload.transactionId) || payload.transactionId < 1)) {
    throw new InvalidMeterEvidenceError('Invalid protocol transaction ID');
  }
  const samples: PhysicalMeterSample[] = [];
  for (const item of payload.meterValue) {
    const reading = cumulativeReading(item.sampledValue, '1.6J');
    if (reading !== undefined) samples.push({ reportedAt: reportedAt(item.timestamp), ...reading });
  }
  return { connectorNumber: payload.connectorId,
    ...(payload.transactionId !== undefined ? { transactionId: String(payload.transactionId) } : {}),
    samples };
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
  const samples: PhysicalMeterSample[] = [];
  for (const item of payload.meterValue ?? []) {
    const reading = cumulativeReading(item.sampledValue, '2.0.1');
    if (reading !== undefined) samples.push({ reportedAt: reportedAt(item.timestamp), ...reading });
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
    samples,
  };
}

export function normalizeMeterValues201(payload: {
  evseId:number;
  meterValue:{timestamp:string;sampledValue:SampledValue[]}[];
}):{evseNumericId:number;samples:PhysicalMeterSample[]}{
  if(!Number.isInteger(payload.evseId)||payload.evseId<0) {
    throw new InvalidMeterEvidenceError('Invalid 2.0.1 EVSE telemetry target');
  }
  const samples:PhysicalMeterSample[]=[];
  for(const item of payload.meterValue){
    const reading=cumulativeReading(item.sampledValue,'2.0.1');
    if(reading!==undefined)samples.push({reportedAt:reportedAt(item.timestamp),...reading});
  }
  return {evseNumericId:payload.evseId,samples};
}
