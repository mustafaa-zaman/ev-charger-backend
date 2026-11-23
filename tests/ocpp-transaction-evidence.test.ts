import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  energyWh, InvalidMeterEvidenceError, normalizeMeterValues16, normalizeMeterValues201, normalizeTransactionEvent201,
} from '../src/modules/ocpp/transaction-evidence.js';

test('energy values preserve Wh exactly and reject unsupported precision', () => {
  assert.equal(energyWh('1.234', 'kWh'), 1234n);
  assert.equal(energyWh('1234', 'Wh'), 1234n);
  assert.equal(energyWh('0.1230', 'kWh'), 123n);
  for (const value of ['-1', 'NaN', '0.0001', 'Infinity']) {
    assert.throws(() => energyWh(value, 'Wh'), InvalidMeterEvidenceError);
  }
  assert.throws(() => energyWh('0.0001', 'kWh'), InvalidMeterEvidenceError);
  assert.throws(() => energyWh('1', 'J'), InvalidMeterEvidenceError);
});

test('1.6 MeterValues selects only cumulative energy and retains transaction identity', () => {
  const event = normalizeMeterValues16({
    connectorId: 1, transactionId: 42,
    meterValue: [{ timestamp: '2026-11-23T00:00:00Z', sampledValue: [
      { value: '20', measurand: 'Power.Active.Import', unit: 'W' },
      { value: '1.25', measurand: 'Energy.Active.Import.Register', unit: 'kWh' },
    ] }],
  });
  assert.equal(event.transactionId, '42');
  assert.deepEqual(event.samples.map((v) => v.meterWh), [1250n]);
  assert.throws(() => normalizeMeterValues16({ connectorId: 0, meterValue: [] }),
    InvalidMeterEvidenceError);
});

test('2.0.1 TransactionEvent extracts stable transaction, sequence and meter evidence', () => {
  const event = normalizeTransactionEvent201({
    eventType: 'Updated', timestamp: '2026-11-23T00:00:00Z', triggerReason: 'MeterValuePeriodic',
    seqNo: 3, transactionInfo: { transactionId: 'tx-17' }, evse: { id: 2, connectorId: 1 },
    meterValue: [{ timestamp: '2026-11-23T00:00:01Z',
      sampledValue: [{ value: 12.345, measurand: 'Energy.Active.Import.Register',
        unitOfMeasure: { unit: 'kWh' } }] }],
  });
  assert.equal(event.transactionId, 'tx-17');
  assert.equal(event.sequenceNumber, 3);
  assert.equal(event.evseNumericId, 2);
  assert.equal(event.samples[0]!.meterWh, 12345n);
  assert.throws(() => normalizeTransactionEvent201({
    eventType: 'Updated', timestamp: '2026-11-23T00:00:00Z', triggerReason: 'MeterValuePeriodic',
    seqNo: 4, transactionInfo: { transactionId: 'tx-17' },
    meterValue: [{ timestamp: '2026-11-23T00:00:01Z',
      sampledValue: [{ value: '12.345', measurand: 'Energy.Active.Import.Register' }] }],
  }), InvalidMeterEvidenceError);
  assert.throws(() => normalizeTransactionEvent201({
    eventType: 'Started', timestamp: 'bad', triggerReason: 'Authorized',
    seqNo: 0, transactionInfo: { transactionId: 'tx' },
  }), InvalidMeterEvidenceError);
});

test('2.0.1 allows Started/Ended without optional EVSE, idToken and meterValue', () => {
  const started=normalizeTransactionEvent201({
    eventType:'Started',timestamp:'2026-11-23T00:00:00Z',
    triggerReason:'RemoteStart',seqNo:0,
    transactionInfo:{transactionId:'tx-optional',remoteStartId:81},
  });
  assert.equal(started.remoteStartId,81);
  assert.equal(started.evseNumericId,undefined);
  assert.deepEqual(started.samples,[]);
  const ended=normalizeTransactionEvent201({
    eventType:'Ended',timestamp:'2026-11-23T01:00:00Z',
    triggerReason:'RemoteStop',seqNo:1,
    transactionInfo:{transactionId:'tx-optional'},
  });
  assert.equal(ended.samples.length,0);
});

test('2.0.1 standalone MeterValues accepts EVSE 0 as non-session telemetry', () => {
  const measured=normalizeMeterValues201({
    evseId:0,meterValue:[{timestamp:'2026-11-23T00:00:00Z',
      sampledValue:[{value:1.45,unitOfMeasure:{unit:'kWh'}}]}],
  });
  assert.equal(measured.evseNumericId,0);
  assert.equal(measured.samples[0]!.meterWh,1450n);
  assert.throws(()=>normalizeMeterValues201({evseId:-1,meterValue:[]}),
    InvalidMeterEvidenceError);
});
