import assert from 'node:assert/strict';
import test from 'node:test';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { SocialVerifier } from '../src/integrations/social/social-verifier.js';

test('Google identity verification checks signature, issuer, audience and nonce', async () => {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...await exportJWK(publicKey), kid: 'test-key', alg: 'RS256', use: 'sig' };
  const keys = createLocalJWKSet({ keys: [jwk] });
  const verifier = new SocialVerifier({ google: ['google-client'] }, { google: keys });
  const token = async (issuer: string, audience: string, nonce: string, verified = true,
    profile: Record<string, unknown> = {}) => new SignJWT({
    nonce, email: 'Test@Example.com', email_verified: verified, ...profile,
  }).setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
    .setIssuer(issuer).setAudience(audience).setSubject('provider-user-1')
    .setIssuedAt().setExpirationTime('5m').sign(privateKey);

  const google = await token('https://accounts.google.com', 'google-client', 'nonce-1');
  assert.deepEqual(await verifier.verify('GOOGLE', google, 'nonce-1'), {
    provider: 'GOOGLE', subject: 'provider-user-1', verifiedEmail: 'test@example.com',
  });
  await assert.rejects(verifier.verify('GOOGLE', google, 'wrong-nonce'));
  await assert.rejects(verifier.verify('GOOGLE', await token('https://accounts.google.com', 'wrong-aud', 'n'), 'n'));
  await assert.rejects(verifier.verify('GOOGLE', await token('wrong-issuer', 'google-client', 'n'), 'n'));
  assert.deepEqual(await verifier.verify('GOOGLE', await token('https://accounts.google.com',
    'google-client', 'unverified', false), 'unverified'), {
    provider: 'GOOGLE', subject: 'provider-user-1',
  });
  const { privateKey: wrongKey } = await generateKeyPair('RS256');
  const forged = await new SignJWT({ nonce: 'n' }).setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
    .setIssuer('https://accounts.google.com').setAudience('google-client')
    .setSubject('provider-user-1').setIssuedAt().setExpirationTime('5m').sign(wrongKey);
  await assert.rejects(verifier.verify('GOOGLE', forged, 'n'));
  await assert.rejects(new SocialVerifier({ google: [] }, { google: keys })
    .verify('GOOGLE', google, 'nonce-1'));

  const rich = await token('https://accounts.google.com', 'google-client', 'profile', true,
    { given_name: ' Ada ', family_name: ' Lovelace ', picture: 'https://lh3.googleusercontent.com/avatar' });
  assert.deepEqual(await verifier.verify('GOOGLE', rich, 'profile'), {
    provider: 'GOOGLE', subject: 'provider-user-1', verifiedEmail: 'test@example.com',
    givenName: 'Ada', familyName: 'Lovelace', pictureUrl: 'https://lh3.googleusercontent.com/avatar',
  });
  const malformed = await token('https://accounts.google.com', 'google-client', 'malformed', true,
    { given_name: '\nInvalid', family_name: 'x'.repeat(101), picture: 'http://example.com/avatar' });
  assert.deepEqual(await verifier.verify('GOOGLE', malformed, 'malformed'), {
    provider: 'GOOGLE', subject: 'provider-user-1', verifiedEmail: 'test@example.com',
  });
  const noExpiry = await new SignJWT({ nonce: 'no-exp', email: 'test@example.com', email_verified: true })
    .setProtectedHeader({ alg: 'RS256', kid: 'test-key' }).setIssuer('https://accounts.google.com')
    .setAudience('google-client').setSubject('provider-user-1').setIssuedAt().sign(privateKey);
  await assert.rejects(verifier.verify('GOOGLE', noExpiry, 'no-exp'));
  const noSubject = await new SignJWT({ nonce: 'no-sub', email: 'test@example.com', email_verified: true })
    .setProtectedHeader({ alg: 'RS256', kid: 'test-key' }).setIssuer('https://accounts.google.com')
    .setAudience('google-client').setIssuedAt().setExpirationTime('5m').sign(privateKey);
  await assert.rejects(verifier.verify('GOOGLE', noSubject, 'no-sub'));
  const expired = await new SignJWT({ nonce: 'expired', email: 'test@example.com', email_verified: true })
    .setProtectedHeader({ alg: 'RS256', kid: 'test-key' }).setIssuer('https://accounts.google.com')
    .setAudience('google-client').setSubject('provider-user-1').setIssuedAt(1).setExpirationTime(2).sign(privateKey);
  await assert.rejects(verifier.verify('GOOGLE', expired, 'expired'));
});
