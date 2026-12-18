import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import type { ValidateFunction } from 'ajv';

export type OcppVersion = '1.6J' | '2.0.1';
export type OcppFrame =
  | { type: 'CALL'; messageId: string; action: string; payload: unknown }
  | { type: 'CALLRESULT'; messageId: string; payload: unknown }
  | { type: 'CALLERROR'; messageId: string; code: string; description: string; details: object };

export class OcppFrameError extends Error {}
/** OCPP-J 4.1.3: a message type number outside 2, 3 and 4 is ignored, not answered. */
export class OcppUnknownMessageTypeError extends OcppFrameError {}
export class OcppCallIdError extends OcppFrameError {
  constructor(readonly messageId:string){super('OCPP message ID exceeds 36 characters');}
}
export class OcppUnsupportedActionError extends Error {}
export class OcppPayloadError extends Error {}

const schemaRoot = fileURLToPath(new URL('../../../ocpp/schemas/', import.meta.url));
const require = createRequire(import.meta.url);
const Ajv = require('ajv') as typeof import('ajv').default;
const AjvDraft04 = require('ajv-draft-04') as typeof import('ajv-draft-04').default;
const addFormats = require('ajv-formats') as typeof import('ajv-formats').default;
const actionPattern = /^[A-Z][A-Za-z0-9]{0,79}$/;

export function parseOcppFrame(raw: string): OcppFrame {
  let value: unknown;
  try { value = JSON.parse(raw); }
  catch { throw new OcppFrameError('Invalid OCPP JSON frame'); }
  if (!Array.isArray(value) || !Number.isInteger(value[0]) ||
      typeof value[1] !== 'string' || !value[1] || value[1].length > 100) {
    throw new OcppFrameError('Invalid OCPP frame envelope');
  }
  if (![2, 3, 4].includes(value[0])) throw new OcppUnknownMessageTypeError('Unknown OCPP message type');
  const messageId = value[1];
  if(messageId.length>36){
    if(value[0]===2 && value.length===4 && typeof value[2]==='string' &&
        actionPattern.test(value[2]) && isObject(value[3]))
      throw new OcppCallIdError(messageId);
    throw new OcppFrameError('OCPP message ID exceeds 36 characters');
  }
  if (value[0] === 2 && value.length === 4 && typeof value[2] === 'string' &&
      actionPattern.test(value[2]) && isObject(value[3])) {
    return { type: 'CALL', messageId, action: value[2], payload: value[3] };
  }
  if (value[0] === 3 && value.length === 3 && isObject(value[2])) {
    return { type: 'CALLRESULT', messageId, payload: value[2] };
  }
  if (value[0] === 4 && value.length === 5 && typeof value[2] === 'string' &&
      typeof value[3] === 'string' && isObject(value[4])) {
    return { type: 'CALLERROR', messageId, code: value[2], description: value[3], details: value[4] };
  }
  throw new OcppFrameError('Invalid OCPP frame envelope');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class OcppSchemaValidator {
  private readonly v16 = addFormats(new AjvDraft04({ strict: false, allErrors: false }));
  private readonly v201 = addFormats(new Ajv({ strict: false, allErrors: false }));
  private readonly compiled = new Map<string, ValidateFunction>();

  constructor() {
    this.v201.addMetaSchema(require('ajv/dist/refs/json-schema-draft-06.json'));
  }

  validate(version: OcppVersion, action: string, direction: 'Request' | 'Response', payload: unknown): void {
    if (!actionPattern.test(action)) throw new OcppUnsupportedActionError('Unsupported OCPP action');
    const key = `${version}:${action}:${direction}`;
    let validator = this.compiled.get(key);
    if (!validator) {
      const filename = version === '1.6J'
        ? `${action}${direction === 'Request' ? '' : 'Response'}.json`
        : `${action}${direction}.json`;
      const path = join(schemaRoot, version === '1.6J' ? 'v16' : 'v201', filename);
      let schema: { $schema?: string };
      try { schema = JSON.parse(readFileSync(path, 'utf8')); }
      catch (error) {
        if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
          throw new OcppUnsupportedActionError('Unsupported OCPP action');
        }
        throw error;
      }
      const draft04 = version === '1.6J' && schema.$schema !== 'http://json-schema.org/draft-06/schema#';
      validator = (draft04 ? this.v16 : this.v201).compile(schema);
      this.compiled.set(key, validator);
    }
    if (!validator(payload)) throw new OcppPayloadError('Payload violates the official OCPP schema');
  }
}
