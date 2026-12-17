import assert from 'node:assert/strict';
import test from 'node:test';
import { operatorRequest, operatorTypes } from '../src/modules/ocpp/ocpp-operator-commands.js';
import { OcppSchemaValidator } from '../src/modules/ocpp/schema-validator.js';

const device = '00000000-0000-4000-8000-000000000001';
const token = { idToken: 'ABC123', type: 'ISO14443' };

test('CustomerInformation builds schema-valid 2.0.1 requests for get and clear', () => {
  const schemas = new OcppSchemaValidator();
  for (const input of [
    { report: true, clear: false, idToken: token },
    { report: true, clear: true, idToken: token },
    { report: false, clear: true, customerIdentifier: 'cust-1' },
  ]) {
    const { action, wire } = operatorRequest('CUSTOMER_INFO', '2.0.1', device, input, 7);
    assert.equal(action, 'CustomerInformation');
    assert.equal(wire.requestId, 7);
    schemas.validate('2.0.1', action, 'Request', wire);
  }
  assert.ok(operatorTypes.includes('OPERATOR_CUSTOMER_INFO'));
});

test('CustomerInformation is 2.0.1 only and needs one reference and one action flag', () => {
  assert.throws(() => operatorRequest('CUSTOMER_INFO', '1.6J', device,
    { report: true, clear: false, idToken: token }, 1), /requires OCPP 2.0.1/);
  for (const input of [
    { report: true, clear: false },
    { report: true, clear: false, idToken: token, customerIdentifier: 'x' },
    { report: false, clear: false, idToken: token },
    { report: true, clear: false, idToken: { idToken: 'a'.repeat(37), type: 'Local' } },
    { report: true, clear: false, customerIdentifier: 'bad value' },
    { report: true, clear: false, idToken: token, extra: 1 },
  ]) assert.throws(() => operatorRequest('CUSTOMER_INFO', '2.0.1', device, input, 1),
    /Invalid parameters/);
});

test('NotifyCustomerInformation reply validates', () => {
  new OcppSchemaValidator().validate('2.0.1', 'NotifyCustomerInformation', 'Response', {});
});

import { CUSTOMER_INFO_REPORT_TIMEOUT_MS, summarizeCustomerReport } from '../src/modules/ocpp/ocpp-customer-information.js';

const t0 = new Date('2026-01-01T00:00:00Z');
const soon = new Date(t0.getTime() + 1_000);
const summarize = (parts: Array<{ seqNo: number; tbc: boolean; conflict?: boolean }>,
  opts: { accepted?: boolean; now?: Date } = {}) =>
  summarizeCustomerReport({ accepted: opts.accepted ?? true, since: t0, parts, now: opts.now ?? soon });

test('report completion needs the final tbc=false part and every sequence number', () => {
  assert.equal(summarize([], { accepted: false }).state, 'NOT_EXPECTED');
  assert.equal(summarize([]).state, 'PENDING');
  assert.equal(summarize([{ seqNo: 0, tbc: true }]).state, 'PENDING');
  assert.deepEqual(summarize([{ seqNo: 0, tbc: false }]),
    { state: 'COMPLETE', receivedParts: 1, missingSeqNo: [], finalSeqNo: 0 });
  assert.equal(summarize([{ seqNo: 1, tbc: false }, { seqNo: 0, tbc: true }]).state, 'COMPLETE');
});

test('gaps, a missing start, silence and conflicts are not reported as complete', () => {
  assert.deepEqual(summarize([{ seqNo: 0, tbc: true }, { seqNo: 2, tbc: false }]).missingSeqNo, [1]);
  assert.equal(summarize([{ seqNo: 0, tbc: true }, { seqNo: 2, tbc: true }]).state, 'INCOMPLETE');
  assert.deepEqual(summarize([{ seqNo: 1, tbc: false }]).missingSeqNo, [0]);
  assert.equal(summarize([{ seqNo: 0, tbc: true }],
    { now: new Date(t0.getTime() + CUSTOMER_INFO_REPORT_TIMEOUT_MS + 1) }).state, 'INCOMPLETE');
  assert.equal(summarize([{ seqNo: 0, tbc: false }, { seqNo: 0, tbc: false, conflict: true }]).state, 'CONFLICT');
  assert.equal(summarize([{ seqNo: 0, tbc: false }, { seqNo: 1, tbc: false }]).state, 'CONFLICT');
  assert.equal(summarize([{ seqNo: 0, tbc: false }, { seqNo: 3, tbc: true }]).state, 'CONFLICT');
});

import { CUSTOMER_INFO_MAX_PARTS, CUSTOMER_INFO_MAX_REPORT_EVENTS } from '../src/modules/ocpp/ocpp-customer-information.js';

test('report processing is bounded for hostile sequence numbers and part counts', () => {
  const started = performance.now();
  for (const seqNo of [2_000_000_000, Number.MAX_SAFE_INTEGER, CUSTOMER_INFO_MAX_PARTS, -1, 1.5, Number.NaN]) {
    const result = summarize([{ seqNo: 0, tbc: true }, { seqNo, tbc: false }]);
    assert.equal(result.state, 'CONFLICT', String(seqNo));
    assert.ok(result.missingSeqNo.length <= CUSTOMER_INFO_MAX_PARTS);
  }
  assert.equal(summarize([{ tbc: false, outOfRange: true }]).state, 'CONFLICT');
  assert.ok(performance.now() - started < 500, 'no work proportional to the sequence number');
});

test('a complete report at the largest accepted size is exact, and a full event table is an anomaly', () => {
  const full = Array.from({ length: CUSTOMER_INFO_MAX_PARTS }, (_, seqNo) =>
    ({ seqNo, tbc: seqNo < CUSTOMER_INFO_MAX_PARTS - 1 }));
  assert.deepEqual(summarize(full), { state: 'COMPLETE', receivedParts: CUSTOMER_INFO_MAX_PARTS,
    missingSeqNo: [], finalSeqNo: CUSTOMER_INFO_MAX_PARTS - 1 });
  const flooded = [...full, ...Array.from({ length: CUSTOMER_INFO_MAX_REPORT_EVENTS - full.length },
    () => ({ seqNo: 0, tbc: false, conflict: true }))];
  assert.equal(flooded.length, CUSTOMER_INFO_MAX_REPORT_EVENTS);
  assert.equal(summarize(flooded).state, 'CONFLICT');
  // Order of arrival never changes the outcome.
  assert.deepEqual(summarize([...full].reverse()), summarize(full));
});
