import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ResendOtpDelivery } from '../src/integrations/email/resend-otp.delivery.js';

test('Resend receives a five-minute email OTP without exposing credentials', async () => {
  let request: RequestInit | undefined;
  const sender = new ResendOtpDelivery('secret-test-key','onboarding@resend.dev',
    (async (_url, init) => { request = init; return new Response('{"id":"sent"}',{status:200}); }) as typeof fetch);
  await sender.send({channel:'EMAIL',destination:'customer@example.test',code:'123456',
    expiresAt:new Date(Date.now()+300000)});
  const body = JSON.parse(String(request?.body));
  assert.equal(body.from,'onboarding@resend.dev');
  assert.deepEqual(body.to,['customer@example.test']);
  assert.match(body.html,/123456/);
  assert.match(body.html,/5 minutes/);
  assert.equal(JSON.stringify(body).includes('secret-test-key'),false);
});

test('Resend failure and SMS return safe unavailable errors', async () => {
  const sender = new ResendOtpDelivery('secret-test-key','example.test',
    (async () => new Response('private provider failure',{status:403})) as typeof fetch);
  const input = {destination:'customer@example.test',code:'123456',expiresAt:new Date()};
  await assert.rejects(sender.send({channel:'EMAIL',...input}),
    (error: Error) => error.message === 'Email OTP delivery is unavailable');
  await assert.rejects(sender.send({channel:'SMS',...input}),
    (error: Error) => error.message === 'SMS OTP is unavailable');
});
