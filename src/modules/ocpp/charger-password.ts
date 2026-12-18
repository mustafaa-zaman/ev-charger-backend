import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';

const OPTIONS = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const HASH_PATTERN = /^scrypt:v1:([a-f0-9]{32}):([a-f0-9]{128})$/;
export const MAX_ACTIVE_CHARGER_CREDENTIALS=8;

function derive(password:string|Buffer,salt:Buffer):Promise<Buffer>{
  return new Promise((resolve,reject)=>scryptCallback(password,salt,64,OPTIONS,
    (error,key)=>error?reject(error):resolve(key)));
}

/** OCPP-J 1.6 section 6.2: the Basic password is a 20-byte key (AuthorizationKey), so newly
 * generated 1.6J passwords are 20 characters. OCPP 2.0.1 A00.FR.205 allows longer ones.
 * Stored credentials of any length keep verifying. */
export function generateChargerPassword(protocolVersion: string): string {
  return randomBytes(protocolVersion === '1.6J' ? 15 : 32).toString('base64url');
}

export async function hashChargerPassword(password: string|Buffer): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password,salt);
  return `scrypt:v1:${salt.toString('hex')}:${key.toString('hex')}`;
}

export async function verifyChargerPassword(password: string|Buffer, reference: string): Promise<boolean> {
  const match = HASH_PATTERN.exec(reference);
  if (!match) return false;
  const actual = await derive(password,Buffer.from(match[1]!, 'hex'));
  return timingSafeEqual(actual, Buffer.from(match[2]!, 'hex'));
}

export function isChargerPasswordHash(reference: string): boolean {
  return HASH_PATTERN.test(reference);
}
