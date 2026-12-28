# Auth and User API contract

The implemented HTTP API uses `/api/v1`. JWT authentication is required by default; only health, OTP request/verify, Google nonce/login and refresh routes use `@Public()`. Swagger is available at `/api/docs` when enabled. Customer Station, Charging read/SSE and financial read APIs are documented in [CUSTOMER-API.md](CUSTOMER-API.md). Operator APIs, real charging control, payment collection and most OCPP actions remain pending; the gateway currently handles Boot, Heartbeat and connector StatusNotification.

## OTP and sessions

`OtpDelivery` is a provider-neutral interface. Email OTP uses Resend when `RESEND_API_KEY` and `RESEND_VERIFIED_DOMAIN` are configured; the sender is `no-reply@<verified-domain>`. The domain must be verified in Resend. SMS OTP uses TextBee only when `SMS_OTP_ENABLED=true`, `TEXTBEE_API_KEY`, and `TEXTBEE_DEVICE_ID` are configured. Both channels work independently. TextBee HTTP acceptance means the SMS was queued; it does not prove handset delivery. Missing configuration or provider failure returns 503 without exposing the code or API key. Challenges store an HMAC-SHA-256 digest, expire after five minutes, allow five attempts and have a per-destination limit of five requests per 15 minutes. SMS requests also have a shared login/linking cooldown (default 60 seconds), a per-IP database budget of 10 per 15 minutes and a global database budget of 100 per 15 minutes, and configurable UTC calendar-day/month budgets (defaults 50/300). A wrong code increments attempts. On a correct code, challenge consumption and user/identity creation share one transaction; a failed validation or write rolls back consumption so the valid code can be retried. Definitive delivery rejection invalidates the challenge. Ambiguous gateway timeout preserves the challenge and cooldown; the client receives `SMS_DELIVERY_UNKNOWN` and must wait before requesting another code.

After a valid SMS or Email OTP, a new account is created without requiring a name, vehicle or other profile data. `firstName` on verification is optional and saved only for a new account; an omitted name uses the internal `Customer` display value. Existing profiles are never overwritten at login. SMS registration needs no email, and Email registration needs no phone. Profile completion remains available through protected `PATCH /users/me`.

Access JWTs expire after 15 minutes and are checked against an active database session. Opaque refresh tokens expire after 30 days, rotate under a row lock and store only a SHA-256 digest. A concurrent old-token retry within ten seconds returns 409; a later authenticated replay revokes the session. Forged tokens cannot revoke a session. Logout, session revocation and account closure immediately invalidate access through the session check.

Configure independent base64-encoded random keys of at least 32 bytes in `AUTH_SIGNING_KEY_BASE64` and `OTP_HASH_KEY_BASE64`. Missing dependent configuration returns 503. Request throttling currently uses per-process memory; OTP destination, cooldown, IP and global SMS budgets use PostgreSQL across instances. See [TEXTBEE-SMS-SETUP.md](TEXTBEE-SMS-SETUP.md) for gateway setup and live acceptance steps.

Phone linking requires an active customer session created within the last ten minutes. The linked OTP is bound to that user, mobile number, and `PHONE_LINK` purpose; a login OTP cannot link a phone, and a link OTP cannot log in. Linking an already claimed phone returns 409; an existing phone cannot be silently replaced. SMS login and linking are unavailable to platform Super Admin accounts. Existing email and Google identities are preserved; customers must sign in and link their phone to retain the same user ID and associated records. Verification serializes updates to the user row, emits a durable security event in the linking transaction and records a platform audit entry. Platform role checks use a fixed internal privileged read because customer RLS hides platform roles.

## Google identity and explicit linking

Google ID tokens are verified server-side against Google's JWKS, issuer, `GOOGLE_CLIENT_IDS` audience, expiry, required `sub` and a one-time server-issued nonce. A new Google account needs a verified email; valid optional `given_name`, `family_name` and HTTPS `picture` claims can populate its profile. The request's optional `firstName` is a fallback, and an absent valid name uses `Customer`. Invalid optional Google profile claims are ignored. An existing Google provider subject can log in directly without changing a manually updated profile. Matching a Google email to an existing user **does not** link accounts: public login returns `ACCOUNT_LINK_REQUIRED`. The user must sign in to the existing account, obtain a nonce, then call protected `POST /auth/social/link` with a verified Google ID token. Provider subject uniqueness prevents linking one Google identity to multiple users. Apple and Facebook login are deferred; their providers are not accepted by this API.

## Response and routes

Success: `{ "success": true, "message": "Operation successful", "data": { ... } }`. Error: `{ "success": false, "message": "...", "data": null, "error": { "code": "ACCOUNT_LINK_REQUIRED" } }`. Business codes come from exception types, independent of message text. Public request/response fields use camelCase; database columns remain snake_case. Health payloads are unwrapped. DTO validation rejects unknown fields.

| Method | Path | Access | Success status |
| --- | --- | --- | --- |
| POST | `/auth/otp/request` | Public; `channel: EMAIL` or enabled `SMS` | 202 |
| POST | `/auth/otp/verify` | Public; valid channel-specific challenge needed | 200 |
| POST | `/auth/phone/link/request` | JWT; recent customer session | 202 |
| POST | `/auth/phone/link/verify` | JWT; own phone-link challenge | 200 |
| POST | `/auth/social/nonce` | Public | 201 |
| POST | `/auth/social` | Public; Google only | 200 |
| POST | `/auth/social/link` | JWT; own account | 200 |
| POST | `/auth/refresh` | Public; valid refresh token needed | 200 |
| POST | `/auth/logout` | JWT | 200 |
| GET, PATCH | `/users/me` | JWT; own profile | 200 |
| DELETE | `/users/me` | JWT; closure request. Returns 409 while charging is active or an issued invoice has an outstanding balance. Wallet balance does not block closure. | 202 |
| GET | `/users/me/sessions` | JWT; own sessions | 200 |
| DELETE | `/users/me/sessions/:id` | JWT; own session | 200 |

`GET /users/me` includes `roles: [{key, scope, organizationId, accessScope}]` for frontend navigation. Platform `SUPER_ADMIN` appears only for an explicit system assignment; organization roles appear only for active memberships in active organizations. `organizationId` and `accessScope` are `null` for platform roles. Customers without an assignment receive `roles: []` and use the customer view. This response is a navigation hint; backend guards still authorize every request. `PATCH /users/me` returns profile fields without the roles list.

The sessions list uses `page` (default 1), `limit` (default 20, maximum 100), optional `platform`, `sortBy=createdAt|lastUsedAt` and `sortOrder=asc|desc`; it returns `meta.page`, `meta.limit`, `meta.total` and `meta.totalPages`. Profile PATCH excludes email and phone changes because they require re-verification. Omitted fields remain unchanged; `lastName: null` and `profileImageUrl: null` clear those nullable fields. `firstName: null` and `preferredLanguage: null` are invalid. Names are trimmed and bounded by database field lengths; control characters, malformed or non-HTTPS image URLs and unknown fields are rejected. Names and images are display data, never credentials. DELETE marks the account `CLOSED`, revokes sessions and writes audit evidence; it does not hard-delete financial or charging records.

Run `npm run test:auth` for Google token verification and Resend/TextBee adapter behavior. The disposable database scripts `verify-auth-http.ts`, `verify-sms-auth-http.ts`, `verify-otp-store.ts` and `verify-session-tokens.ts` check HTTP and storage behavior after migrations; provider requests are intercepted in tests. GitHub Actions runs them on isolated PostGIS databases. Automated tests do not prove inbox or handset delivery.
