# TextBee SMS OTP setup

SMS sign-in is disabled by default. Email OTP through Resend and Google login are independent of TextBee.

1. Create a TextBee account and register an Android gateway device following the [getting started guide](https://textbee.dev/docs/getting-started). Keep its SIM active, the phone online, and SMS permissions enabled. Check carrier balance and TextBee account quotas.
2. Create a server-side TextBee API key. Configure `TEXTBEE_API_KEY` and the registered `TEXTBEE_DEVICE_ID` as secrets in each intended environment. Never put them in the mobile app, source control, Swagger, or client responses.
3. Configure independent `AUTH_SIGNING_KEY_BASE64` and `OTP_HASH_KEY_BASE64` secrets. Set `SMS_OTP_ENABLED=true` only in an environment with a working gateway. `SMS_PROVIDER=textbee`, `TEXTBEE_TIMEOUT_MS=10000` (allowed 1000–30000), and `SMS_RESEND_COOLDOWN_SECONDS=60` (allowed 30–300), `SMS_DAILY_REQUEST_LIMIT=50`, and `SMS_MONTHLY_REQUEST_LIMIT=300` are defaults. These match the current [TextBee Free plan limits](https://textbee.dev/pricing). Set the daily limit to 0 only for a plan with no daily provider cap; configure the monthly limit for the purchased plan (for example, Pro 5000). Counts use UTC calendar boundaries and include login and linking requests, including definitively rejected or uncertain gateway requests. Keep development, test, and production credentials separate.
4. Request an OTP with `POST /api/v1/auth/otp/request` and `{ "channel": "SMS", "destination": "+919876543210" }`. The 202 response contains `challengeId` and `expiresAt`, never the code. It means [TextBee accepted the batch](https://textbee.dev/docs/sending-sms/delivery-status), not that the carrier delivered it. Verify with `POST /api/v1/auth/otp/verify`, the same channel/number/challenge and six-digit code. `firstName` is optional for new and existing accounts; users can complete their profile later.
5. To preserve an existing email or Google account, sign in first, then call protected `POST /api/v1/auth/phone/link/request` with `{ "destination": "+919876543210" }` from a session less than ten minutes old. Call `POST /api/v1/auth/phone/link/verify` with that destination, returned `challengeId`, and SMS code. A subsequent SMS login returns the original user ID. The successful link produces a durable security event and platform audit entry; simultaneous link attempts for different numbers serialize on the user row. A number already linked elsewhere returns 409. Phone replacement and account merging are not supported.

The backend creates and hashes a random six-digit code. Each challenge expires five minutes after creation, has five attempts, and works once. SMS requests share a destination budget of five per 15 minutes, a configurable resend cooldown, an IP budget of ten per 15 minutes, and a global budget of 100 per 15 minutes in PostgreSQL. UTC daily and monthly budgets are also enforced in PostgreSQL across instances. The HTTP throttler adds a per-process limit. A definitive gateway rejection invalidates the challenge. A timeout may mean the request reached TextBee; the API returns `SMS_DELIVERY_UNKNOWN` and keeps the challenge/cooldown without automatically resending. Never display a success confirmation as proof of physical SMS delivery.

## Manual real-device acceptance

This checklist requires a configured TextBee device and a handset that can receive its SMS. Automated CI uses an intercepted HTTP transport and never sends real SMS.

- Verify gateway device online, SIM functioning, SMS permissions granted, key and device ID valid, and regional sending permitted.
- Request one code to a controlled international mobile number; verify TextBee batch acceptance and actual handset receipt. Check the code, challenge ID and expiration without copying them to logs or issue trackers.
- Verify login with the received code and confirm `GET /api/v1/users/me` returns the intended account. Confirm reuse and wrong codes fail.
- Sign in with an existing email or Google account, link a different controlled phone, then sign in by SMS and confirm the same user ID and existing resources.
- Check gateway offline, bad key, exhausted quota and timeout behavior in a safe nonproduction environment. No provider failure should expose code, message body or API key.

Use `npm run test:auth` and `DB_VERIFY_DATABASE=ev_charger_sms_auth_verify npx tsx scripts/verify-sms-auth-http.ts` against a **migrated disposable PostGIS database** for automated checks. Never run the integration script against production.
