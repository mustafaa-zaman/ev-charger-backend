import 'reflect-metadata';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { Controller, Get } from '@nestjs/common';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule, getOptionsToken, getStorageToken,
  type ThrottlerModuleOptions, type ThrottlerStorage } from '@nestjs/throttler';
import { parseTrustedProxyCidrs } from '../src/config/env.js';
import { HttpExceptionFilter } from '../src/common/http-exception.filter.js';

class ProbeController {
  probe(): string { return 'ok'; }
}
Controller('proxy-probe')(ProbeController);
const descriptor = Object.getOwnPropertyDescriptor(ProbeController.prototype, 'probe');
assert.ok(descriptor);
Get()(ProbeController.prototype, 'probe', descriptor);

async function createApp(trusted: string[]): Promise<NestFastifyApplication> {
  const module = await Test.createTestingModule({
    imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 1 }])],
    controllers: [ProbeController],
    providers: [{ provide: APP_GUARD,
      useFactory: (options: ThrottlerModuleOptions, storage: ThrottlerStorage, reflector: Reflector) =>
        new ThrottlerGuard(options, storage, reflector),
      inject: [getOptionsToken(), getStorageToken(), Reflector] }],
  }).compile();
  const app = module.createNestApplication<NestFastifyApplication>(
    new FastifyAdapter({ trustProxy: trusted.length ? trusted : false }));
  app.useGlobalFilters(new HttpExceptionFilter());
  await app.init();
  return app;
}

test('trusted proxy clients receive separate real-IP rate limits', async () => {
  const app = await createApp(parseTrustedProxyCidrs('127.0.0.1/32'));
  try {
    const request = (ip: string) => app.inject({ method: 'GET', url: '/proxy-probe',
      remoteAddress: '127.0.0.1', headers: { 'x-forwarded-for': ip } });
    assert.equal((await request('198.51.100.1')).statusCode, 200);
    assert.equal((await request('198.51.100.2')).statusCode, 200);
    assert.equal((await request('198.51.100.1')).statusCode, 429);
  } finally { await app.close(); }
});

test('untrusted direct client cannot evade the rate limit with a spoofed header', async () => {
  const app = await createApp(parseTrustedProxyCidrs('10.0.0.0/8'));
  try {
    const request = (ip: string) => app.inject({ method: 'GET', url: '/proxy-probe',
      remoteAddress: '192.0.2.50', headers: { 'x-forwarded-for': ip } });
    assert.equal((await request('198.51.100.1')).statusCode, 200);
    assert.equal((await request('198.51.100.2')).statusCode, 429);
  } finally { await app.close(); }
});

test('proxy list rejects malformed and trust-all entries at startup', () => {
  for (const value of ['0.0.0.0/0', '::/0', '127.0.0.1/33', '127.0.0.1,', 'proxy.local']) {
    const result = spawnSync(process.execPath,
      ['--import', 'tsx', '--input-type=module', '-e', "import './src/config/env.ts'"],
      { cwd: process.cwd(), env: { ...process.env, NODE_ENV: 'test', TRUSTED_PROXY_CIDRS: value },
        encoding: 'utf8' });
    assert.notEqual(result.status, 0, value);
    assert.match(result.stderr, /TRUSTED_PROXY_CIDRS/);
  }
  assert.deepEqual(parseTrustedProxyCidrs(''), []);
  assert.deepEqual(parseTrustedProxyCidrs('127.0.0.1/32, ::1'), ['127.0.0.1/32', '::1']);
});
