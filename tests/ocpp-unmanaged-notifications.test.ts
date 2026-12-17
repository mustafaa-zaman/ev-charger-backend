import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import test from 'node:test';
import { UNMANAGED_201_NOTIFICATIONS } from '../src/modules/ocpp/ocpp-unmanaged-notifications.js';
import { OcppSchemaValidator } from '../src/modules/ocpp/schema-validator.js';

test('unmanaged 2.0.1 notification replies are valid against the official response schemas', () => {
  const validator = new OcppSchemaValidator();
  for (const [action, reply] of Object.entries(UNMANAGED_201_NOTIFICATIONS))
    assert.doesNotThrow(() => validator.validate('2.0.1', action, 'Response', reply), action);
});

test('unmanaged 2.0.1 notifications are real charger-originated actions with request schemas', () => {
  const files = new Set(readdirSync('ocpp-details/OCPP-2.0.1_all_files/OCPP-2.0.1_part3_JSON_schemas'));
  for (const action of Object.keys(UNMANAGED_201_NOTIFICATIONS)) {
    assert.ok(files.has(`${action}Request.json`), `${action} request schema`);
    assert.ok(files.has(`${action}Response.json`), `${action} response schema`);
  }
});
