# Auth and User API contract

The implemented HTTP API uses `/api/v1`. JWT authentication is required by default; only health, OTP request/verify, Google nonce/login and refresh routes use `@Public()`. Swagger is available at `/api/docs` when enabled. Customer Station, Charging read/SSE and financial read APIs are documented in [CUSTOMER-API.md](CUSTOMER-API.md). Operator APIs, real charging control, payment collection and most OCPP actions remain pending; the gateway currently handles Boot, Heartbeat and connector StatusNotification.

## OTP and sessions

`OtpDelivery` is a provider-neutral interface. Email OTP uses Resend when `RESEND_API_KEY` and `RESEND_VERIFIED_DOMAIN` are configured; the sender is `no-reply@<verified-domain>`. The domain must be verified in Resend. Missing configuration or provider failure returns 503 without exposing the code or API key. SMS OTP request and verification return `SMS_OTP_UNAVAILABLE` (503) until an SMS provider is integrated. Challenges store an HMAC-SHA-256 digest, expire after five minutes, allow five attempts and have a per-destination limit of five requests per 15 minutes. A wrong code increments attempts. On a correct code, challenge consumption and user/identity creation share one transaction; a failed validation or write rolls back consumption so the valid code can be retried. Delivery failure invalidates the challenge.

Access JWTs expire after 15 minutes and are checked against an active database session. Opaque refresh tokens expire after 30 days, rotate under a row lock and store only a SHA-256 digest. A concurrent old-token retry within ten seconds returns 409; a later authenticated replay revokes the session. Forged tokens cannot revoke a session. Logout, session revocation and account closure immediately invalidate access through the session check.

Configure independent base64-encoded random keys of at least 32 bytes in `AUTH_SIGNING_KEY_BASE64` and `OTP_HASH_KEY_BASE64`. Missing dependent configuration returns 503. Request throttling currently uses per-process memory; OTP destination limits use PostgreSQL. Shared rate-limit storage is needed before multiple API instances are deployed.

## Google identity and explicit linking

Google ID tokens are verified server-side against Google's JWKS, issuer, `GOOGLE_CLIENT_IDS` audience, expiry and a one-time server-issued nonce. A new Google account needs a verified email and `firstName`. An existing Google provider subject can log in directly. Matching a Google email to an existing user **does not** link accounts: public login returns `ACCOUNT_LINK_REQUIRED`. The user must sign in to the existing account, obtain a nonce, then call protected `POST /auth/social/link` with a verified Google ID token. Provider subject uniqueness prevents linking one Google identity to multiple users. Apple and Facebook login are deferred; their providers are not accepted by this API.

## Response and routes

Success: `{ "success": true, "message": "Operation successful", "data": { ... } }`. Error: `{ "success": false, "message": "...", "data": null, "error": { "code": "ACCOUNT_LINK_REQUIRED" } }`. Business codes come from exception types, independent of message text. Public request/response fields use camelCase; database columns remain snake_case. Health payloads are unwrapped. DTO validation rejects unknown fields.

| Method | Path | Access | Success status |
| --- | --- | --- | --- |
| POST | `/auth/otp/request` | Public; email delivery configured, `channel: EMAIL` | 202 |
| POST | `/auth/otp/verify` | Public; valid email challenge needed | 200 |
| POST | `/auth/social/nonce` | Public | 201 |
| POST | `/auth/social` | Public; Google only | 200 |
| POST | `/auth/social/link` | JWT; own account | 200 |
| POST | `/auth/refresh` | Public; valid refresh token needed | 200 |
| POST | `/auth/logout` | JWT | 200 |
| GET, PATCH | `/users/me` | JWT; own profile | 200 |
| DELETE | `/users/me` | JWT; closure request | 202 |
| GET | `/users/me/sessions` | JWT; own sessions | 200 |
| DELETE | `/users/me/sessions/:id` | JWT; own session | 200 |

The sessions list uses `page` (default 1), `limit` (default 20, maximum 100), optional `platform`, `sortBy=createdAt|lastUsedAt` and `sortOrder=asc|desc`; it returns `meta.page`, `meta.limit`, `meta.total` and `meta.totalPages`. Profile PATCH excludes email and phone changes because they require re-verification. Omitted fields remain unchanged; `lastName: null` and `profileImageUrl: null` clear those nullable fields. `firstName: null` and `preferredLanguage: null` are invalid. DELETE marks the account `CLOSED`, revokes sessions and writes audit evidence; it does not hard-delete financial or charging records.

Run `npm run test:auth` for Google token verification and the Resend adapter's request/error handling. The disposable database scripts `verify-auth-http.ts`, `verify-otp-store.ts` and `verify-session-tokens.ts` check the end-to-end HTTP and storage behavior after migrations; the HTTP script uses the real Resend adapter with a test-only HTTP transport. GitHub Actions runs them on isolated PostGIS databases. Live email delivery needs a verified Resend domain, a production API key and a recipient mailbox, then a manual request/verify/login check against the deployed `/api/v1/auth/otp` routes. Automated tests do not prove inbox delivery.
