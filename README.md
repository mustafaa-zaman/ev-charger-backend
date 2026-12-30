# EV Charging backend

NestJS/Fastify backend for the EV charging platform. Customer, Super Admin and organization/CPO APIs, reservation booking, Razorpay checkout, wallet settlement, charging orchestration, invoice issuance and OCPP 1.6J/2.0.1 command and transaction processing are implemented and covered by simulator and isolated database tests. Physical charger interoperability, credentialed live payment validation and production activation require separate acceptance evidence. Independent gateway/worker processes, Redis/BullMQ and external OCPI APIs remain later stages.

## Local setup

Requires Node.js 20.19+ and PostgreSQL with PostGIS. Copy `.env.example` to `.env`. Set `MIGRATION_DATABASE_URL` to a database owner and `DATABASE_URL` to a separate runtime role that does not own tables or bypass RLS. The local development setup uses an `ev-charger-db` container with persistent `ev-charger-pgdata` storage on port 55432; start or provide that database before migrations. The initial migration creates the PostGIS, citext and btree_gist extensions.

```sh
npm install
npx prisma migrate deploy
npx prisma migrate status
npm run generate
npm run dev
```

`npm run dev` builds with the TypeScript compiler, then watches source changes and restarts the compiled server. This preserves decorator metadata required by NestJS Swagger. The first startup includes a build; use Ctrl+C to stop both watchers.

For a production-style local check:

```sh
npm run typecheck
npm run build
npm start
```

Endpoints:

- `GET /api/v1/health/live` checks the API process.
- `GET /api/v1/health/ready` checks PostgreSQL and the PostGIS extension. It returns 503 without a configured or reachable database.
- `/api/docs` and `/api/docs-json` expose Swagger UI/OpenAPI outside production, unless `SWAGGER_ENABLED` overrides it.

Each country runs the same backend codebase on its own VPS with its own PostgreSQL database and environment configuration; migrations and runtime grants apply to that country's database only. The customer frontend is a Next.js PWA. After migrations, grant the runtime role `USAGE` on schema `public` and the required `SELECT`, `INSERT`, `UPDATE`, `DELETE` privileges on application tables. Grant `EXECUTE` on `public.ev_public_coupon_redemption_counts(uuid,uuid)` only to the runtime role; its default public grant is revoked. This function returns aggregate counts for a published coupon without exposing other customers' redemption rows. RLS still applies to tenant/user-scoped tables. `DATABASE_URL` is mandatory in production. `AUTH_SIGNING_KEY_BASE64` and `OTP_HASH_KEY_BASE64` need independent random 32-byte keys encoded as base64. Email OTP requires `RESEND_API_KEY` and `RESEND_VERIFIED_DOMAIN`; the sender is `no-reply@<verified-domain>`. Configure both in that country's backend environment after verifying the domain in Resend, then restart the backend. Without both values, email OTP requests return 503. SMS OTP is opt-in through `SMS_OTP_ENABLED=true`, `TEXTBEE_API_KEY` and `TEXTBEE_DEVICE_ID`; see [TextBee SMS setup](docs/TEXTBEE-SMS-SETUP.md). It remains unavailable when disabled or unconfigured. Database-backed `SMS_DAILY_REQUEST_LIMIT` and `SMS_MONTHLY_REQUEST_LIMIT` default to 50 and 300 for the TextBee Free plan. `GOOGLE_CLIENT_IDS` is a comma-separated list of allowed Google token audiences. `CORS_ORIGINS` lists allowed browser origins; its default is empty. Never use example passwords in a shared environment.

Invoice email delivery is disabled by default. Set `INVOICE_EMAIL_WORKER_ENABLED=true` explicitly in the production environment during deployment, with the existing Resend API key and verified sender configured. When enabled, the independent API-process worker sends eligible unpublished charging and reservation invoice emails, including older unsent invoices; it does not run in the charging request path. Verified recipient, billing email preference, durable delivery marker and retry checks still apply. Set the flag to `false` to stop new claims without changing invoice generation.

Database models are grouped in `prisma/models/`; migrations are centralized in `prisma/migrations/`. The owner URL is used by Prisma migrations. Auth/User, customer Vehicle/Station, finance read, review, support, promotion, charging history and reservation history APIs exist. Charging history includes owner-scoped events and a bearer-authenticated SSE stream of actual persisted session and latest meter changes. Customer charging and reservations require authenticated commissioned hardware, verified capabilities and the durable command worker; unsupported or unconfigured operations fail safely. Payment intents and invoice downloads require verified external adapters. Super Admin charger onboarding now creates a database-backed, salted scrypt Basic Auth credential atomically with the device; generated passwords appear once in the write response. Existing devices can receive, rotate and revoke credentials through `/api/v1/admin/chargers/:id/credentials`. Production must set the application-level `OCPP_PUBLIC_WSS_BASE_URL` to its trusted direct-TLS gateway before activating this release. See [charger onboarding](docs/ADMIN-API.md) and [OCPP contract](docs/OCPP-CONTRACT.md).
The existing `platform_settings` migration introduced country/currency defaults and nullable organization overrides. Super Admin configuration APIs resolve effective values dynamically; a missing applicable charging price fails closed. Review migration and existing-data compatibility notes in [DATABASE.md](docs/DATABASE.md) before any deployment. Local or CI migration success does not authorize a production migration.

The charging contract defines the protocol-neutral adapter and session lifecycle in `src/modules/charging/`, with deterministic simulator tests. See [charging contract](docs/CHARGING-CONTRACT.md) and [OCPP gateway contract](docs/OCPP-CONTRACT.md). Customer QR resolution, authenticated command routing, start/stop orchestration, evidence processing and history reads are implemented behind hardware and deployment gates. No production simulator target is enabled.

Source layout: `src/config/` holds environment configuration; `src/common/` holds shared API responses, the global guard metadata, interceptor and filter; `src/database/` holds the global Prisma module/service; `src/modules/` holds Auth, Users, Vehicles, Stations, Wallet, Payments, Invoices, Reviews, Support, Promotions, Reservations, Admin, Health, Charging and OCPP; `src/integrations/social/` verifies Google tokens and `src/integrations/email/` sends email OTP through Resend and `src/integrations/sms/` sends SMS OTP through TextBee. `src/main.ts` and `src/app.module.ts` remain entry points. Charging HTTP reads exist; start/stop return 503 until a charger target is approved.

The [Auth and User API contract](docs/AUTH-CONTRACT.md), [Customer API contract](docs/CUSTOMER-API.md), [Admin API](docs/ADMIN-API.md) [Organization API](docs/ORGANIZATION-API.md) and [Organization finance](docs/ORGANIZATION-FINANCE.md) list implemented `/api/v1` endpoints. JWT protection is global with explicit `@Public()` routes. Admin authorization requires an active system SUPER_ADMIN platform role; organization ownership alone is insufficient. Google ID tokens are verified server-side; Apple and Facebook login remain deferred. Email OTP uses Resend when configured; SMS OTP uses TextBee when enabled and configured. Organization/CPO management, reservation booking/cancellation, OCPP commands and payment collection are implemented. OCPI remains deferred. Operational use of charging and payments depends on configured hardware, provider credentials and deployment gates.

For development workflow, API and data conventions, module ownership and regression evidence, read [AGENTS.md](AGENTS.md), [engineering standards](docs/ENGINEERING-STANDARDS.md) and [testing strategy](docs/TESTING-STRATEGY.md). `AdminModule` owns shared management mutation providers exported to `OrganizationsModule`; pure station status and response mapping live under `src/modules/stations/`.

REST responses use `{ "success": true, "message": "Operation successful", "data": ... }` on success. Errors use `{ "success": false, "message": "...", "data": null, "error": { "code": "..." } }` with the original HTTP status. Public fields use camelCase. `GET /api/v1/users/me/sessions?page=1&limit=20&sortBy=createdAt&sortOrder=desc` returns paginated `meta`; `platform` filters sessions. Logout and session revocation return HTTP 200 with `data: null`; account closure returns HTTP 202. Health endpoints retain raw health payloads. See `/api/docs` for DTOs.

Verification commands: `npx prisma validate`, `npm run typecheck`, `npm run lint`, `npm run build`, `npm run test:auth`, `npm run test:charging`, `npm run test:ocpp-schema`, `npm run test:ocpp-adapters` and `npm run test:coverage`. The coverage gate needs Node.js 22.8+ and currently covers only the OCPP schema validator and status adapters (95% lines/functions, 85% branches); it is not a whole-backend coverage claim. GitHub Actions uses Node.js 22, migrates disposable PostGIS databases and runs HTTP, RLS, financial and OCPP WebSocket integration checks. Each local integration script requires its named disposable database; never point it at the main application database.
