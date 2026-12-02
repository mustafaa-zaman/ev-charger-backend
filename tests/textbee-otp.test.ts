import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TextBeeOtpDelivery } from '../src/integrations/sms/textbee-otp.delivery.js';
import { ChannelOtpDelivery } from '../src/modules/auth/channel-otp.delivery.js';
import { UnknownOtpDeliveryError } from '../src/modules/auth/otp-delivery.js';
import { InvalidDestinationError, normalizeDestination } from '../src/modules/auth/otp-challenge.js';

const sms = { channel: 'SMS' as const, destination: '+919876543210', code: '123456',
  challengeId: '00000000-0000-4000-8000-000000000001',
  expiresAt: new Date(Date.now() + 300_000) };
const accepted = () => new Response(JSON.stringify({ data: { success: true,
  smsBatchId: 'batch123', recipientCount: 1 } }), { status: 200 });

test('TextBee sends one SMS through the configured device with bounded transport', async () => {
  let request: RequestInit | undefined;
  let endpoint: URL | RequestInfo | undefined;
  const sender = new TextBeeOtpDelivery('secret-test-key', 'device123', 7000,
    (async (url, init) => { endpoint = url; request = init; return accepted(); }) as typeof fetch);
  await sender.send(sms);
  assert.equal(endpoint, 'https://api.textbee.dev/api/v1/gateway/send-sms');
  assert.equal(request?.method, 'POST');
  assert.equal((request?.headers as Record<string, string>)['x-api-key'], 'secret-test-key');
  assert.equal(request?.signal?.aborted, false);
  const body = JSON.parse(String(request?.body));
  assert.deepEqual(body.recipients, [sms.destination]);
  assert.equal(body.deviceId, 'device123');
  assert.match(body.message, /123456/);
  assert.match(body.message, /5 minutes/);
  assert.equal(JSON.stringify(body).includes('secret-test-key'), false);
});

test('TextBee failure modes stay sanitized and uncertain sends are distinguished', async () => {
  const cases = [
    [new Response('{}', { status: 401 }), 'SMS_PROVIDER_AUTH_FAILED'],
    [new Response('{}', { status: 429 }), 'SMS_PROVIDER_QUOTA_EXHAUSTED'],
    [new Response(JSON.stringify({ data: { success: false } }), { status: 200 }), 'SMS_DELIVERY_UNAVAILABLE'],
    [new Response('{}', { status: 500 }), 'UNKNOWN'],
    [new Response('{', { status: 200 }), 'UNKNOWN'],
    [new Response(JSON.stringify({ data: { success: true } }), { status: 200 }), 'UNKNOWN'],
  ] as const;
  for (const [response, expected] of cases) {
    const sender = new TextBeeOtpDelivery('secret-test-key', 'device123', 1000,
      (async () => response) as typeof fetch);
    await assert.rejects(sender.send(sms), (error: Error & { code?: string }) => {
      assert.equal(error instanceof UnknownOtpDeliveryError ? 'UNKNOWN' : error.code, expected);
      assert.equal(error.message.includes(sms.code), false);
      assert.equal(error.message.includes('secret-test-key'), false);
      return true;
    });
  }
  const network = new TextBeeOtpDelivery('secret-test-key', 'device123', 1000,
    (async () => { throw new Error('secret-test-key 123456'); }) as typeof fetch);
  await assert.rejects(network.send(sms), UnknownOtpDeliveryError);
  await assert.rejects(new TextBeeOtpDelivery().send(sms),
    (error: Error & { code?: string }) => error.code === 'SMS_OTP_UNAVAILABLE');
});

test('Email and SMS adapters are independent', async () => {
  const calls: string[] = [];
  const delivery = new ChannelOtpDelivery(
    { async send() { calls.push('email'); } },
    { async send() { calls.push('sms'); } });
  await delivery.send({ ...sms, channel: 'EMAIL', destination: 'a@example.test' });
  await delivery.send(sms);
  assert.deepEqual(calls, ['email', 'sms']);
  await assert.rejects(new ChannelOtpDelivery({ async send() {} }).send(sms),
    (error: Error & { code?: string }) => error.code === 'SMS_OTP_UNAVAILABLE');
});

test('international mobile numbers normalize to canonical E.164', () => {
  for (const phone of ['+919876543210', '+923001234567', '+447911123456', '+12025550123'])
    assert.equal(normalizeDestination('SMS', phone), phone);
  assert.equal(normalizeDestination('SMS', '+91 98765 43210'), '+919876543210');
  for (const phone of ['9876543210', '+9112345', '+9198765432100', '+999123456789', '+911123456789'])
    assert.throws(() => normalizeDestination('SMS', phone), InvalidDestinationError);
});
