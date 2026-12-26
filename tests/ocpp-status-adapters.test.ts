import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeStatus16 } from '../src/modules/ocpp/ocpp16.adapter.js';
import { normalizeStatus201 } from '../src/modules/ocpp/ocpp201.adapter.js';
import { InvalidStatusEvidenceError } from '../src/modules/ocpp/status-evidence.js';

test('1.6J maps physical connector status and preserves error evidence', () => {
  const evidence = normalizeStatus16({ connectorId: 1, status: 'Faulted',
    errorCode: 'GroundFailure', info: 'Ground fault', timestamp: '2026-01-01T00:00:00Z' });
  assert.equal(evidence.connectorNumber, 1);
  assert.equal(evidence.evseNumericId, undefined);
  assert.equal(evidence.status, 'FAULTED');
  assert.equal(evidence.errorCode, 'GroundFailure');
  assert.equal(evidence.info, 'Ground fault');
  assert.equal(evidence.reportedAt.toISOString(), '2026-01-01T00:00:00.000Z');
  assert.equal(normalizeStatus16({ connectorId: 0, status: 'Available',
    errorCode: 'NoError' }).connectorNumber,0);
  assert.equal(normalizeStatus16({ connectorId: 0, status: 'Faulted',
    errorCode: 'GroundFailure' }).status,'FAULTED');
  assert.throws(() => normalizeStatus16({ connectorId: 0, status: 'Preparing',
    errorCode: 'NoError' }),InvalidStatusEvidenceError);
});

test('2.0.1 keeps EVSE identity and does not treat Occupied as charging', () => {
  const evidence = normalizeStatus201({ evseId: 2, connectorId: 1,
    connectorStatus: 'Occupied', timestamp: '2026-01-01T00:00:00Z' });
  assert.equal(evidence.evseNumericId, 2);
  assert.equal(evidence.connectorNumber, 1);
  assert.equal(evidence.status, 'UNKNOWN');
  assert.equal(evidence.errorCode, null);
  assert.throws(() => normalizeStatus201({ evseId: 0, connectorId: 1,
    connectorStatus: 'Available', timestamp: '2026-01-01T00:00:00Z' }), InvalidStatusEvidenceError);
});

test('both versions keep the raw time of a charger clock up to five minutes ahead', () => {
  const timestamp = new Date(Date.now() + 4 * 60_000).toISOString();
  assert.equal(normalizeStatus16({ connectorId: 1, status: 'Faulted',
    errorCode: 'GroundFailure', timestamp }).reportedAt.toISOString(), timestamp);
  assert.equal(normalizeStatus201({ evseId: 1, connectorId: 1,
    connectorStatus: 'Faulted', timestamp }).reportedAt.toISOString(), timestamp);
});

test('both versions reject future status evidence', () => {
  const future = new Date(Date.now() + 6 * 60_000).toISOString();
  assert.throws(() => normalizeStatus16({ connectorId: 1, status: 'Available',
    errorCode: 'NoError', timestamp: future }), InvalidStatusEvidenceError);
  assert.throws(() => normalizeStatus201({ evseId: 1, connectorId: 1,
    connectorStatus: 'Available', timestamp: future }), InvalidStatusEvidenceError);
});
