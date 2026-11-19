# Provider-neutral OTP authentication boundary

`OtpDelivery`, `OtpChallengeService` and a Prisma-backed challenge store form the OTP core. The delivery provider has not been selected. Auth and User HTTP endpoints exist, but `POST /auth/otp/request` fails with 503 until a real SMS/email adapter and delivery credentials are configured. Tests replace the adapter only inside the test process; no OTP or fake login is exposed in the running application.

- The delivery adapter receives the channel, normalized destination, six-digit code and expiry. The service returns only challenge ID and expiry to its trusted caller; code and provider credentials must never enter an HTTP response or log.
- Challenges contain an HMAC-SHA-256 code digest using a secret key of at least 32 bytes. The code expires after five minutes, allows at most five verification attempts, and can be consumed once. The secret must come from a secure environment/secret store when the module is wired.
- Request limits allow at most five challenges per destination per 15 minutes. A transaction advisory lock serializes count and insert for that destination. Delivery failure invalidates the challenge.
- The Prisma store uses an anonymous transaction with RLS context explicitly cleared. Verification locks the challenge row before checking and updating attempts/consumption. The Auth controller applies per-process request limits; production OTP delivery still requires a provider adapter and credentials.
- Google and Apple social login uses provider-signed identity tokens. Facebook login is not enabled.

## Session tokens

`SessionTokenService` issues 15-minute HS256 access JWTs through `jose` and 30-day opaque refresh tokens. Access verification checks issuer, audience, algorithm, signed subject/session ID, active user and a non-revoked database session. Refresh tokens carry an HMAC-authenticated session ID and random nonce; only their SHA-256 digests are stored. Rotation locks the session row. A simultaneous old-token retry within ten seconds returns 409 without issuing another token; authenticated old-token reuse after that window revokes the session. Forged tokens cannot revoke a session. Session revocation immediately invalidates access tokens because verification checks the database session. The signing key must have at least 32 random bytes and come from a secret store when the service is wired. Session issuance must only follow a trusted OTP or social identity verification; a caller-supplied user ID is never sufficient.

The Auth module binds the OTP core, signed sessions, bearer guard and User endpoints. `AUTH_SIGNING_KEY_BASE64` and `OTP_HASH_KEY_BASE64` each need an independent base64-encoded random key of at least 32 bytes. Without them, dependent endpoints fail with 503. Never reuse the example placeholders or log these values. The default OTP adapter is deliberately unconfigured; a real provider must implement `OtpDelivery.send`. The rate limiter uses per-process memory initially, while OTP destination limits use PostgreSQL; use shared rate-limit storage before running multiple API instances.

Google and Apple mobile ID tokens are verified against provider JWKS, issuer, configured client IDs, expiry and a one-time server-issued nonce. Configure `GOOGLE_CLIENT_IDS` and `APPLE_CLIENT_IDS` as comma-separated audience IDs. The client obtains a nonce from `POST /auth/social/nonce`, passes it to the provider flow, then sends the identity token and nonce to `POST /auth/social`. The nonce is consumed once in the existing idempotency table. A new account requires a verified provider email and `firstName`; subsequent Apple logins can use the linked provider subject if Apple omits email. Apple web authorization-code exchange requires separate Apple credentials and is not included in this mobile-token path. Facebook login is not enabled without an approved provider verification contract.

HTTP endpoints under `/api/v1`:

Auth and User responses have `success`, `message` and `data`; failures also have a stable `error.code` and preserve the HTTP status. The active sessions list is paginated with `page` (default 1), `limit` (default 20, maximum 100), `total` and `totalPages` metadata. Logout and session revocation return 200 with `data: null`; account closure returns 202 with `data: null`. Health responses remain unwrapped.

| Method | Path | Access |
| --- | --- | --- |
| POST | `/auth/otp/request` | Public; configured delivery required |
| POST | `/auth/otp/verify` | Public; verified challenge required |
| POST | `/auth/social/nonce` | Public |
| POST | `/auth/social` | Public; configured Google/Apple audience required |
| POST | `/auth/refresh` | Public; valid refresh token required |
| POST | `/auth/logout` | Bearer token |
| GET, PATCH, DELETE | `/users/me` | Bearer token |
| GET | `/users/me/sessions` | Bearer token |
| DELETE | `/users/me/sessions/:id` | Bearer token; own session only |

Profile PATCH excludes email and phone changes because those require re-verification. DELETE marks the account `CLOSED`, revokes sessions and writes narrowly scoped audit evidence; it does not hard-delete financial or charging records. Scoped routes use the authenticated user ID, never a user ID from the request body.

Run the integration check only on a disposable migrated `ev_charger_auth_verify` database with `DB_VERIFY_DATABASE=ev_charger_auth_verify npx tsx scripts/verify-otp-store.ts`.
