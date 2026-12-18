import { createHash } from 'node:crypto';
import { z } from 'zod';

/** OCPP 2.0.1 C09 permits "a shared central account identifier" as the group.
 * The value is opaque and bound to both tenant and account, so identical user
 * identifiers in different tenants can never produce the same group. */
export const accountGroupId = (organizationId: string, userId: string): string =>
  'G' + createHash('sha256').update(`ocpp-group:v1:${organizationId}:${userId}`).digest('hex').slice(0, 35);

/** Master Pass configuration stored in `charger_capabilities.configuration` for
 * the key `masterPass`. Tokens are SHA-256 digests with a mandatory expiry. */
const masterPassConfig = z.strictObject({
  groupIdToken: z.string().regex(/^[A-Za-z0-9*\-_=:+|@.]{1,36}$/),
  tokens: z.array(z.strictObject({
    hash: z.string().regex(/^[a-f0-9]{64}$/),
    validUntil: z.iso.datetime({ offset: true }),
  })).max(20),
});
export type MasterPassConfig = z.infer<typeof masterPassConfig>;

export function parseMasterPass(value: unknown): MasterPassConfig | null {
  const parsed = masterPassConfig.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export const masterPassTokenValid = (config: MasterPassConfig, hash: string, at: Date): boolean =>
  config.tokens.some(t => t.hash === hash && Date.parse(t.validUntil) > at.getTime());
