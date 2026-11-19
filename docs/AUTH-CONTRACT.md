# Provider-neutral OTP authentication boundary

The first auth slice defines `OtpDelivery`, `OtpChallengeService` and a Prisma-backed challenge store. The delivery provider has not been selected. No OTP request/verify HTTP endpoint is exposed until a real SMS/email adapter, delivery credentials, session issuance and request-level rate limits are configured.

- The delivery adapter receives the channel, normalized destination, six-digit code and expiry. The service returns only challenge ID and expiry to its trusted caller; code and provider credentials must never enter an HTTP response or log.
- Challenges contain an HMAC-SHA-256 code digest using a secret key of at least 32 bytes. The code expires after five minutes, allows at most five verification attempts, and can be consumed once. The secret must come from a secure environment/secret store when the module is wired.
- Request limits allow at most five challenges per destination per 15 minutes. A transaction advisory lock serializes count and insert for that destination. Delivery failure invalidates the challenge.
- The Prisma store uses an anonymous transaction with RLS context explicitly cleared. Verification locks the challenge row before checking and updating attempts/consumption. The future auth controller must add IP/device limits, abuse controls, verified-user creation/linking, secure access/refresh session issuance and provider-specific delivery handling before exposing a login endpoint.
- Social login remains a separate verified-identity adapter; client-supplied Google/Apple/Facebook claims cannot be trusted without provider token verification.

Run the integration check only on a disposable migrated `ev_charger_auth_verify` database with `DB_VERIFY_DATABASE=ev_charger_auth_verify npx tsx scripts/verify-otp-store.ts`.
