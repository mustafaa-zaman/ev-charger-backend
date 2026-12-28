import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Controller, Get, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { ApiException } from '../src/common/api-exception.js';
import { HttpExceptionFilter } from '../src/common/http-exception.filter.js';

class FaultController {
  failure() {
    const error = new Error('SQL parameter secret@example.test 923001234567');
    Object.assign(error, { code: 'P2002' });
    throw error;
  }

  invalid() {
    throw new ApiException('INVALID_REQUEST', 'Invalid request', 400);
  }
}
Controller('filter-test')(FaultController);
const failureDescriptor = Object.getOwnPropertyDescriptor(FaultController.prototype, 'failure');
const invalidDescriptor = Object.getOwnPropertyDescriptor(FaultController.prototype, 'invalid');
assert.ok(failureDescriptor && invalidDescriptor);
Get('failure/:id')(FaultController.prototype, 'failure', failureDescriptor);
Get('invalid')(FaultController.prototype, 'invalid', invalidDescriptor);

test('unexpected 500 logs safe cause once and preserves the client response', async () => {
  const module = await Test.createTestingModule({ controllers: [FaultController] }).compile();
  const app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
  app.useGlobalFilters(new HttpExceptionFilter());
  await app.init();
  const logged: unknown[] = [];
  const originalError = Logger.prototype.error;
  Logger.prototype.error = function (message: unknown) { logged.push(message); };
  try {
    const failure = await app.inject({ method: 'GET',
      url: '/filter-test/failure/private-value?email=secret@example.test',
      headers: { authorization: 'Bearer private-token', 'x-forwarded-for': '192.0.2.10' } });
    assert.equal(failure.statusCode, 500);
    assert.deepEqual(failure.json(), { success: false, message: 'Internal server error',
      data: null, error: { code: 'INTERNAL_ERROR' } });
    assert.equal(logged.length, 1);
    const entry = logged[0];
    assert.ok(entry && typeof entry === 'object');
    assert.deepEqual(Object.keys(entry).sort(),
      ['errorCode', 'errorName', 'method', 'requestId', 'route', 'stack'].sort());
    assert.equal(Reflect.get(entry, 'method'), 'GET');
    assert.equal(Reflect.get(entry, 'route'), '/filter-test/failure/:id');
    assert.equal(Reflect.get(entry, 'errorName'), 'Error');
    assert.equal(Reflect.get(entry, 'errorCode'), 'P2002');
    assert.ok(Reflect.get(entry, 'stack'));
    assert.doesNotMatch(JSON.stringify(entry),
      /secret@example\.test|923001234567|private-token|private-value|192\.0\.2\.10/);
    const invalid = await app.inject({ method: 'GET', url: '/filter-test/invalid' });
    assert.equal(invalid.statusCode, 400);
    assert.equal(logged.length, 1);
  } finally {
    Logger.prototype.error = originalError;
    await app.close();
  }
});
