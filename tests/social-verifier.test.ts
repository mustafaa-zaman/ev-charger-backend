import assert from 'node:assert/strict';
import test from 'node:test';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { SocialVerifier } from '../src/integrations/social/social-verifier.js';

test('Google and Apple identity verification checks signature, issuer, audience and nonce', async () => {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...await exportJWK(publicKey), kid: 'test-key', alg: 'RS256', use: 'sig' };
  const keys = createLocalJWKSet({ keys: [jwk] });
  const verifier = new SocialVerifier({ google: ['google-client'], apple: ['apple-client'] },
    { google: keys, apple: keys });
  const token = async (issuer: string, audience: string, nonce: string) => new SignJWT({
    nonce, email: 'Test@Example.com', email_verified: true,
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
  const apple = await token('https://appleid.apple.com', 'apple-client', 'apple-nonce');
  assert.equal((await verifier.verify('APPLE', apple, 'apple-nonce')).subject, 'provider-user-1');
  await assert.rejects(new SocialVerifier({ google: [], apple: [] }, { google: keys, apple: keys })
    .verify('GOOGLE', google, 'nonce-1'));
});
