// Pure, protocol-specific physical meter evidence extraction.
// Call only after OCPP schema validation; never infer physical charging from a command ACK.
export class InvalidMeterEvidenceError extends Error {}

export interface PhysicalMeterSample {
  reportedAt: Date;
  meterWh: bigint;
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

function reportedAt(value: string): Date {
  const parsed = new Date(value);
  if (!value || !Number.isFinite(parsed.getTime())) {
    throw new InvalidMeterEvidenceError('Invalid meter sample timestamp');
  }
  return parsed;
}

// Reject negative, non-finite, and sub-Wh readings rather than silently rounding.
export function energyWh(value: string, unit: string = 'Wh'): bigint {
  if (unit !== 'Wh' && unit !== 'kWh') {
    throw new InvalidMeterEvidenceError('Unsupported energy unit');
  }
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) {
    throw new InvalidMeterEvidenceError('Invalid cumulative energy reading');
  }
  const [whole, fractional = ''] = value.split('.');
  if (unit === 'Wh') {
    if (fractional.replace(/0/g, '').length) {
      throw new InvalidMeterEvidenceError('Sub-Wh precision is unsupported');
    }
    return BigInt(whole!);
  }
  if (fractional.length > 3 && /[1-9]/.test(fractional.slice(3))) {
    throw new InvalidMeterEvidenceError('Sub-Wh precision is unsupported');
  }
  return BigInt(whole!) * 1000n + BigInt((fractional.slice(0, 3) + '000').slice(0, 3));
}

interface SampledValue {
  value: string | number;
  measurand?: string;
  unit?: string;
  unitOfMeasure?: { unit?: string; multiplier?: number };
}

function cumulativeReading(samples: SampledValue[], version: '1.6J' | '2.0.1'): bigint | undefined {
  const candidates = samples.filter((sample) =>
    (sample.measurand ?? 'Energy.Active.Import.Register') === 'Energy.Active.Import.Register');
  if (candidates.length === 0) return undefined;
  if (candidates.length !== 1) {
    throw new InvalidMeterEvidenceError('Ambiguous cumulative import readings');
  }
  const sample = candidates[0]!;
  const unit = version === '1.6J' ? (sample.unit ?? 'Wh') : (sample.unitOfMeasure?.unit ?? 'Wh');
  if (version === '2.0.1' && sample.unitOfMeasure?.multiplier !== undefined &&
      sample.unitOfMeasure.multiplier !== 0) {
    throw new InvalidMeterEvidenceError('Unsupported unit multiplier');
  }
  if (version === '1.6J' && typeof sample.value !== 'string') {
    throw new InvalidMeterEvidenceError('OCPP 1.6 energy value must be a string');
  }
  if (version === '2.0.1' && (typeof sample.value !== 'number' ||
      !Number.isFinite(sample.value) || sample.value < 0)) {
    throw new InvalidMeterEvidenceError('OCPP 2.0.1 energy value must be a finite number');
  }
  return energyWh(String(sample.value), unit);
}

export function normalizeMeterValues16(payload: {
  connectorId: number;
  transactionId?: number;
  meterValue: { timestamp: string; sampledValue: SampledValue[] }[];
}): { connectorNumber: number; transactionId?: string; samples: PhysicalMeterSample[] } {
  if (!Number.isInteger(payload.connectorId) || payload.connectorId < 1) {
    throw new InvalidMeterEvidenceError('Connector zero is not a physical connector');
  }
  if (payload.transactionId !== undefined &&
      (!Number.isSafeInteger(payload.transactionId) || payload.transactionId < 0)) {
    throw new InvalidMeterEvidenceError('Invalid protocol transaction ID');
  }
  const samples: PhysicalMeterSample[] = [];
  for (const item of payload.meterValue) {
    const wh = cumulativeReading(item.sampledValue, '1.6J');
    if (wh !== undefined) samples.push({ reportedAt: reportedAt(item.timestamp), meterWh: wh });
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
    const wh = cumulativeReading(item.sampledValue, '2.0.1');
    if (wh !== undefined) samples.push({ reportedAt: reportedAt(item.timestamp), meterWh: wh });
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
    const wh=cumulativeReading(item.sampledValue,'2.0.1');
    if(wh!==undefined)samples.push({reportedAt:reportedAt(item.timestamp),meterWh:wh});
  }
  return {evseNumericId:payload.evseId,samples};
}
