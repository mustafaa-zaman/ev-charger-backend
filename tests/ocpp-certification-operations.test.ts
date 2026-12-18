import assert from 'node:assert/strict';
import test from 'node:test';
import { OcppSchemaValidator } from '../src/modules/ocpp/schema-validator.js';

process.env.OCPP_PUBLIC_WSS_BASE_URL = 'wss://csms.example.test';
const { operatorRequest, operatorBodySchema } = await import('../src/modules/ocpp/ocpp-operator-commands.js');
const schemas = new OcppSchemaValidator();
const device = '00000000-0000-4000-8000-000000000001';
const build = (kind: Parameters<typeof operatorRequest>[0], version: '1.6J' | '2.0.1', input: unknown) => {
  const built = operatorRequest(kind, version, device, input, 1, 'CP-1');
  schemas.validate(version, built.action, 'Request', JSON.parse(JSON.stringify(built.wire)));
  return built;
};

test('1.6J TC_067_CSMS: ClearChargingProfile by id, by criteria and all remaining', () => {
  assert.deepEqual(build('PROFILE_CLEAR', '1.6J', { chargingProfileId: 11 }).wire, { id: 11 });
  assert.deepEqual(build('PROFILE_CLEAR', '1.6J', { connectorId: 1, chargingProfilePurpose: 'TxDefaultProfile', stackLevel: 2 }).wire,
    { connectorId: 1, chargingProfilePurpose: 'TxDefaultProfile', stackLevel: 2 });
  assert.deepEqual(build('PROFILE_CLEAR', '1.6J', { stackLevel: 0 }).wire, { stackLevel: 0 });
  assert.deepEqual(build('PROFILE_CLEAR', '1.6J', { all: true }).wire, {});
  for (const bad of [{}, { all: true, stackLevel: 1 }, { chargingProfileId: 1, stackLevel: 1 },
    { connectorId: -1 }, { stackLevel: 100 }, { chargingProfilePurpose: 'Other' }])
    assert.throws(() => operatorRequest('PROFILE_CLEAR', '1.6J', device, bad, 1), /Invalid parameters/);
  assert.throws(() => operatorRequest('PROFILE_CLEAR', '2.0.1', device, { all: true }, 1), /requires OCPP 1.6J/);
});

test('2.0.1 TC_B_06/B_07/B_08_CSMS: read OfflineThreshold, AuthorizeRemoteStart and instance variables', () => {
  assert.deepEqual(build('CONFIG_READ', '2.0.1', { keys: ['OfflineThreshold'] }).wire,
    { getVariableData: [{ component: { name: 'OCPPCommCtrlr' }, variable: { name: 'OfflineThreshold' } }] });
  assert.deepEqual(build('CONFIG_READ', '2.0.1', { keys: ['OfflineThreshold', 'AuthorizeRemoteStart'] }).wire,
    { getVariableData: [{ component: { name: 'OCPPCommCtrlr' }, variable: { name: 'OfflineThreshold' } },
      { component: { name: 'AuthCtrlr' }, variable: { name: 'AuthorizeRemoteStart' } }] });
  const limits = build('CONFIG_READ', '2.0.1', { keys: ['ItemsPerMessageGetReport', 'ItemsPerMessageGetVariables',
    'BytesPerMessageGetReport', 'BytesPerMessageGetVariables'] }).wire.getVariableData as Array<{
    component: { name: string }; variable: { name: string; instance: string } }>;
  assert.deepEqual(limits.map(x => [x.component.name, x.variable.name, x.variable.instance]), [
    ['DeviceDataCtrlr', 'ItemsPerMessage', 'GetReport'], ['DeviceDataCtrlr', 'ItemsPerMessage', 'GetVariables'],
    ['DeviceDataCtrlr', 'BytesPerMessage', 'GetReport'], ['DeviceDataCtrlr', 'BytesPerMessage', 'GetVariables']]);
  assert.throws(() => operatorRequest('CONFIG_READ', '1.6J', device, { keys: ['OfflineThreshold'] }, 1), /requires OCPP 2.0.1/);
  assert.deepEqual(build('CONFIG_READ', '1.6J', { keys: ['HeartbeatInterval'] }).wire, { key: ['HeartbeatInterval'] });
});

test('2.0.1 TC_B_09_CSMS: write OfflineThreshold; authorization settings stay read-only', () => {
  assert.deepEqual(build('CONFIG_WRITE', '2.0.1', { key: 'OfflineThreshold', value: 123 }).wire,
    { setVariableData: [{ component: { name: 'OCPPCommCtrlr' }, variable: { name: 'OfflineThreshold' }, attributeValue: '123' }] });
  assert.deepEqual(build('CONFIG_WRITE', '1.6J', { key: 'HeartbeatInterval', value: 60 }).wire,
    { key: 'HeartbeatInterval', value: '60' });
  assert.throws(() => operatorRequest('CONFIG_WRITE', '1.6J', device, { key: 'OfflineThreshold', value: 1 }, 1), /requires OCPP 2.0.1/);
  for (const bad of [{ key: 'AuthorizeRemoteStart', value: false }, { key: 'LocalPreAuthorize', value: 1 },
    { key: 'OfflineThreshold', value: 0 }, { key: 'OfflineThreshold', value: '5' }])
    assert.throws(() => operatorRequest('CONFIG_WRITE', '2.0.1', device, bad, 1), /Invalid parameters/);
});

test('2.0.1 TC_B_42/B_44_CSMS: SetNetworkProfile keeps Security Profile 2 and this CSMS endpoint', () => {
  const { action, wire } = build('SET_NETWORK_PROFILE', '2.0.1', { configurationSlot: 2, ocppInterface: 'Wired0', messageTimeout: 30 });
  assert.equal(action, 'SetNetworkProfile');
  assert.deepEqual(wire, { configurationSlot: 2, connectionData: { ocppVersion: 'OCPP20', ocppTransport: 'JSON',
    ocppCsmsUrl: 'wss://csms.example.test/ocpp/CP-1', messageTimeout: 30, securityProfile: 2, ocppInterface: 'Wired0' } });
  assert.equal(build('SET_NETWORK_PROFILE', '2.0.1', { configurationSlot: 1 }).wire.configurationSlot, 1);
  for (const status of ['Accepted', 'Rejected', 'Failed']) schemas.validate('2.0.1', 'SetNetworkProfile', 'Response', { status });
  // The caller cannot choose the URL, transport, version or security profile.
  for (const extra of [{ ocppCsmsUrl: 'ws://evil.example/x' }, { securityProfile: 1 }, { securityProfile: 3 },
    { ocppTransport: 'SOAP' }, { connectionData: {} }])
    assert.throws(() => operatorRequest('SET_NETWORK_PROFILE', '2.0.1', device, { configurationSlot: 1, ...extra }, 1, 'CP-1'),
      /Invalid parameters/);
  assert.throws(() => operatorRequest('SET_NETWORK_PROFILE', '1.6J', device, { configurationSlot: 1 }, 1, 'CP-1'), /require OCPP 2.0.1/);
  assert.throws(() => operatorRequest('SET_NETWORK_PROFILE', '2.0.1', device, { configurationSlot: 0 }, 1, 'CP-1'), /Invalid parameters/);
  assert.throws(() => operatorRequest('SET_NETWORK_PROFILE', '2.0.1', device, { configurationSlot: 1 }, 1), /registered charger identity/);
});

test('1.6J TC_043_3/4/5_CSMS: SendLocalList Full, Differential and Failed handling', () => {
  const expiryDate = new Date(Date.now() + 86_400_000).toISOString();
  const full = build('SEND_LOCAL_LIST', '1.6J', { listVersion: 2, updateType: 'Full',
    entries: [{ idTag: 'CARD-1', expiryDate }, { idTag: 'CARD-2', expiryDate }] });
  assert.equal(full.action, 'SendLocalList');
  assert.deepEqual(full.wire, { listVersion: 2, updateType: 'Full', localAuthorizationList: [
    { idTag: 'CARD-1', idTagInfo: { status: 'Accepted', expiryDate } },
    { idTag: 'CARD-2', idTagInfo: { status: 'Accepted', expiryDate } }] });
  const diff = build('SEND_LOCAL_LIST', '1.6J', { listVersion: 3, updateType: 'Differential',
    entries: [{ idTag: 'CARD-3', expiryDate }, { idTag: 'CARD-1', remove: true }] });
  assert.deepEqual(diff.wire.localAuthorizationList, [
    { idTag: 'CARD-3', idTagInfo: { status: 'Accepted', expiryDate } }, { idTag: 'CARD-1' }]);
  assert.deepEqual(build('SEND_LOCAL_LIST', '1.6J', { listVersion: 4, updateType: 'Full', entries: [] }).wire,
    { listVersion: 4, updateType: 'Full' });
  for (const status of ['Accepted', 'Failed', 'NotSupported', 'VersionMismatch'])
    schemas.validate('1.6J', 'SendLocalList', 'Response', { status });
});

test('SendLocalList rejects unsafe or unexplicit lists and 2.0.1 devices', () => {
  const expiryDate = new Date(Date.now() + 86_400_000).toISOString();
  const entry = { idTag: 'CARD-1', expiryDate };
  for (const bad of [
    { listVersion: 0, updateType: 'Full', entries: [] },
    { listVersion: 1, updateType: 'Differential', entries: [] },
    { listVersion: 1, updateType: 'Full', entries: [{ idTag: 'CARD-1', remove: true }] },
    { listVersion: 1, updateType: 'Full', entries: [entry, entry] },
    { listVersion: 1, updateType: 'Full', entries: [{ idTag: 'x'.repeat(21), expiryDate }] },
    { listVersion: 1, updateType: 'Full', entries: [{ idTag: 'CARD-1' }] },
    { listVersion: 1, updateType: 'Full', entries: [{ idTag: 'CARD-1', expiryDate, parentIdTag: 'GROUP' }] },
    { listVersion: 1, updateType: 'Full', entries: [{ idTag: 'CARD-1', expiryDate, status: 'Blocked' }] },
    { listVersion: 1, updateType: 'Full', entries: Array.from({ length: 101 }, (_, i) => ({ idTag: `C${i}`, expiryDate })) },
    { listVersion: 1, updateType: 'Reset', entries: [] },
  ]) assert.throws(() => operatorRequest('SEND_LOCAL_LIST', '1.6J', device, bad, 1), /Invalid parameters/);
  assert.throws(() => operatorRequest('SEND_LOCAL_LIST', '2.0.1', device,
    { listVersion: 1, updateType: 'Full', entries: [entry] }, 1), /requires OCPP 1.6J/);
});

test('new operator routes publish exact request schemas', () => {
  for (const kind of ['SET_NETWORK_PROFILE', 'SEND_LOCAL_LIST', 'PROFILE_CLEAR', 'CONFIG_WRITE', 'CONFIG_READ'] as const)
    assert.ok(operatorBodySchema(kind));
});

test('retrieve-all GetConfiguration is 1.6J only and leaves the keyed read contract unchanged', () => {
  const built = operatorRequest('CONFIG_READ_ALL', '1.6J', '00000000-0000-4000-8000-000000000001', {}, 1);
  assert.equal(built.action, 'GetConfiguration');
  assert.deepEqual(built.wire, {});
  assert.throws(() => operatorRequest('CONFIG_READ_ALL', '2.0.1', '00000000-0000-4000-8000-000000000001', {}, 1),
    /requires OCPP 1\.6J/);
  assert.throws(() => operatorRequest('CONFIG_READ', '1.6J', '00000000-0000-4000-8000-000000000001', {}, 1));
});
