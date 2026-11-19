# Provider-neutral OTP authentication boundary

The first auth slice defines `OtpDelivery`, `OtpChallengeService` and a Prisma-backed challenge store. The delivery provider has not been selected. No OTP request/verify HTTP endpoint is exposed until a real SMS/email adapter, delivery credentials, session issuance and request-level rate limits are configured.

- The delivery adapter receives the channel, normalized destination, six-digit code and expiry. The service returns only challenge ID and expiry to its trusted caller; code and provider credentials must never enter an HTTP response or log.
- Challenges contain an HMAC-SHA-256 code digest using a secret key of at least 32 bytes. The code expires after five minutes, allows at most five verification attempts, and can be consumed once. The secret must come from a secure environment/secret store when the module is wired.
- Request limits allow at most five challenges per destination per 15 minutes. A transaction advisory lock serializes count and insert for that destination. Delivery failure invalidates the challenge.
- The Prisma store uses an anonymous transaction with RLS context explicitly cleared. Verification locks the challenge row before checking and updating attempts/consumption. The future auth controller must add IP/device limits, abuse controls, verified-user creation/linking, secure access/refresh session issuance and provider-specific delivery handling before exposing a login endpoint.
- Social login remains a separate verified-identity adapter; client-supplied Google/Apple/Facebook claims cannot be trusted without provider token verification.

## Session tokens

`SessionTokenService` issues 15-minute HS256 access JWTs through `jose` and 30-day opaque refresh tokens. Access verification checks issuer, audience, algorithm, signed subject/session ID, active user and a non-revoked database session. Refresh tokens are stored only as SHA-256 digests, rotated under a row lock, and a reused old token is rejected. Session revocation immediately invalidates access tokens because verification checks the database session. The signing key must have at least 32 random bytes and come from a secret store when the service is wired. Session issuance must only follow a trusted OTP or social identity verification; a caller-supplied user ID is never sufficient.

The OTP and session services are backend cores, not exposed controllers. A future auth module will bind a real delivery provider, signing key and HTTP authorization guard; request/session metadata and user creation/linking are still required for public endpoints.

Run the integration check only on a disposable migrated `ev_charger_auth_verify` database with `DB_VERIFY_DATABASE=ev_charger_auth_verify npx tsx scripts/verify-otp-store.ts`.
