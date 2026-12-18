import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { OcppCallIdError, OcppFrameError, OcppPayloadError, OcppSchemaValidator,
  OcppUnknownMessageTypeError, OcppUnsupportedActionError, parseOcppFrame } from '../src/modules/ocpp/schema-validator.js';

const schemas = new OcppSchemaValidator();

test('OCPP-J envelope accepts only correctly shaped CALL, CALLRESULT and CALLERROR frames', () => {
  assert.deepEqual(parseOcppFrame('[2,"message-1","Heartbeat",{}]'), {
    type: 'CALL', messageId: 'message-1', action: 'Heartbeat', payload: {},
  });
  assert.equal(parseOcppFrame('[3,"message-1",{}]').type, 'CALLRESULT');
  assert.equal(parseOcppFrame('[4,"message-1","FormationViolation","Bad data",{}]').type, 'CALLERROR');
  for (const raw of ['not json', '{}', '[2,"", "Heartbeat", {}]',
    '[2,"id","Heartbeat",{},99]', '[2,"id","Heartbeat",[]]',
    '[3,"id",[]]', '[4,"id","Error","description",null]']) {
    assert.throws(() => parseOcppFrame(raw), OcppFrameError);
  }
  assert.equal(parseOcppFrame(JSON.stringify([2,'a'.repeat(36),'Heartbeat',{}])).type,'CALL');
  assert.throws(()=>parseOcppFrame(JSON.stringify([2,'a'.repeat(37),'Heartbeat',{}])),
    OcppCallIdError);
  assert.throws(()=>parseOcppFrame(JSON.stringify([3,'a'.repeat(37),{}])),OcppFrameError);
});

test('an unknown message type is told apart from a malformed frame', () => {
  for (const raw of ['[5,"id",{}]', '[6,"id","Action",{}]', '[1,"id"]'])
    assert.throws(() => parseOcppFrame(raw), OcppUnknownMessageTypeError);
  for (const raw of ['["5","id",{}]', '[5.5,"id",{}]', '[5]', '[5,"",{}]', '[2,"id"]'])
    assert.throws(() => parseOcppFrame(raw),
      (error: unknown) => error instanceof OcppFrameError && !(error instanceof OcppUnknownMessageTypeError));
});

test('official 1.6J draft-04 request and response schemas reject wrong payloads', () => {
  schemas.validate('1.6J', 'BootNotification', 'Request', {
    chargePointVendor: 'Test Vendor', chargePointModel: 'Model A',
  });
  schemas.validate('1.6J', 'BootNotification', 'Response', {
    status: 'Accepted', currentTime: '2026-11-19T12:00:00Z', interval: 300,
  });
  assert.throws(() => schemas.validate('1.6J', 'BootNotification', 'Request', {
    chargingStation: { model: 'Model A', vendorName: 'Vendor' }, reason: 'PowerUp',
  }), OcppPayloadError);
  assert.throws(() => schemas.validate('1.6J', 'BootNotification', 'Response', {
    status: 'Accepted', currentTime: 'not-a-date', interval: 300,
  }), OcppPayloadError);
  assert.throws(() => schemas.validate('1.6J', 'Heartbeat', 'Request', { extra: true }), OcppPayloadError);
});

test('official 2.0.1 draft-06 schemas keep EVSE-era message semantics separate', () => {
  schemas.validate('2.0.1', 'BootNotification', 'Request', {
    chargingStation: { model: 'Model B', vendorName: 'Vendor' }, reason: 'PowerUp',
  });
  schemas.validate('2.0.1', 'BootNotification', 'Response', {
    status: 'Accepted', currentTime: '2026-11-19T12:00:00Z', interval: 300,
  });
  schemas.validate('2.0.1', 'Heartbeat', 'Request', {});
  assert.throws(() => schemas.validate('2.0.1', 'BootNotification', 'Request', {
    chargePointVendor: 'Test Vendor', chargePointModel: 'Model A',
  }), OcppPayloadError);
  assert.throws(() => schemas.validate('2.0.1', 'BootNotification', 'Request', {
    chargingStation: { model: 'Model B', vendorName: 'Vendor' }, reason: 'InvalidReason',
  }), OcppPayloadError);
  assert.throws(() => schemas.validate('2.0.1', 'NotAnAction', 'Request', {}), OcppUnsupportedActionError);
  assert.throws(() => schemas.validate('1.6J', '../BootNotification', 'Request', {}), OcppUnsupportedActionError);
});

test('OCPP 1.6 JSON erratum 2025-04 accepts both Celsius spellings in meter and stop data', () => {
  const timestamp='2026-12-16T00:00:00Z';
  for(const unit of ['Celcius','Celsius']){
    const samples=[{timestamp,sampledValue:[{value:'20.5',measurand:'Temperature',unit}]}];
    schemas.validate('1.6J','MeterValues','Request',{connectorId:1,meterValue:samples});
    schemas.validate('1.6J','StopTransaction','Request',{
      transactionId:1,meterStop:458,timestamp,transactionData:samples,
    });
  }
});

test('security event notifications use the official extension payload and response for both versions', () => {
  for (const version of ['1.6J', '2.0.1'] as const) {
    const payload = { type: 'InvalidCentralSystemCertificate', timestamp: '2026-12-16T00:00:00Z' };
    schemas.validate(version, 'SecurityEventNotification', 'Request', payload);
    schemas.validate(version, 'SecurityEventNotification', 'Response', {});
    assert.throws(() => schemas.validate(version, 'SecurityEventNotification', 'Request',
      { ...payload, techInfo: 'x'.repeat(256) }), OcppPayloadError);
    assert.throws(() => schemas.validate(version, 'SecurityEventNotification', 'Response',
      { status: 'Accepted' }), OcppPayloadError);
  }
});

test('every vendored official schema compiles under its correct JSON Schema draft', () => {
  for (const [version, directory] of [['1.6J', 'v16'], ['2.0.1', 'v201']] as const) {
    for (const filename of readdirSync(join(process.cwd(), 'ocpp/schemas', directory))) {
      if (!filename.endsWith('.json')) continue;
      const base = filename.slice(0, -5);
      const direction = base.endsWith('Response') ? 'Response' : 'Request';
      const action = version === '1.6J' && direction === 'Request'
        ? base : base.slice(0, direction === 'Response' ? -8 : -7);
      try { schemas.validate(version, action, direction, {}); }
      catch (error) { if (!(error instanceof OcppPayloadError)) throw error; }
    }
  }
});
