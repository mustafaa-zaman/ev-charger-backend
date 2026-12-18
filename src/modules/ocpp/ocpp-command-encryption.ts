import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export class UnsafeOcppCommandError extends Error {}

export type EncryptionEnvelope = {
  nonce: string; ciphertext: string; tag: string;
};

export function commandKey(): Buffer {
  const raw = process.env.OCPP_COMMAND_KEY_BASE64;
  const key = raw && /^[A-Za-z0-9+/]+={0,2}$/.test(raw) ? Buffer.from(raw, 'base64') : Buffer.alloc(0);
  if (key.length !== 32) {
    throw new UnsafeOcppCommandError('OCPP command encryption key must be a 32-byte base64 secret');
  }
  return key;
}
export function encryptToken(token: string, aad: string): EncryptionEnvelope {
  if (!token || token.length > 36) throw new UnsafeOcppCommandError('Invalid short-lived remote token');
  return encryptCommandValue(token,aad);
}

export function encryptCommandValue(token:string,aad:string):EncryptionEnvelope {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', commandKey(), iv);
  cipher.setAAD(Buffer.from(aad));
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return {
    nonce: iv.toString('base64'), ciphertext: ciphertext.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
  };
}
export function decryptToken(envelope: EncryptionEnvelope, aad: string): string {
  const decipher = createDecipheriv('aes-256-gcm', commandKey(), Buffer.from(envelope.nonce, 'base64'));
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
    decipher.final()]).toString('utf8');
}
