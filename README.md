# EV Charging backend

NestJS/Fastify backend for the global EV charging platform. Auth/User, customer Vehicle and public Station discovery HTTP APIs, the database schema and a charging contract/simulator are implemented. OCPP Gateway logic will live behind an internal module boundary when implemented; worker functionality can run inside the same deployment initially. Independent gateway/worker processes, Redis/BullMQ and external OCPI APIs are later stages.

## Local setup

Requires Node.js 20.19+ and PostgreSQL with PostGIS. Copy `.env.example` to `.env`. Set `MIGRATION_DATABASE_URL` to a database owner and `DATABASE_URL` to a separate runtime role that does not own tables or bypass RLS. The local development setup uses an `ev-charger-db` container with persistent `ev-charger-pgdata` storage on port 55432; start or provide that database before migrations. The initial migration creates the PostGIS, citext and btree_gist extensions.

```sh
npm install
npx prisma migrate deploy
npx prisma migrate status
npm run generate
npm run dev
```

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

After migrations, grant the runtime role `USAGE` on schema `public` and the required `SELECT`, `INSERT`, `UPDATE`, `DELETE` privileges on application tables. RLS still applies to tenant/user-scoped tables. `DATABASE_URL` is mandatory in production. `AUTH_SIGNING_KEY_BASE64` and `OTP_HASH_KEY_BASE64` need independent random 32-byte keys encoded as base64. `GOOGLE_CLIENT_IDS` is a comma-separated list of allowed Google token audiences. `CORS_ORIGINS` lists allowed browser origins; its default is empty. Never use example passwords in a shared environment.

Database models are grouped in `prisma/models/`; migrations are centralized in `prisma/migrations/`. The owner URL is used by Prisma migrations. Auth/User and customer Vehicle/Station discovery APIs exist; other business APIs remain later stages.

The first charging implementation slice defines the protocol-neutral adapter and session lifecycle in `src/modules/charging/`, with a deterministic simulator harness. See [charging contract](docs/CHARGING-CONTRACT.md). Run `npm run test:charging` for the contract checks. Customer charging endpoints and persistence orchestration are not wired yet.

Source layout: `src/config/` holds environment configuration; `src/common/` holds shared API responses, the global guard metadata, interceptor and filter; `src/database/` holds the global Prisma module/service; `src/modules/` holds Auth, Users, Vehicles, Stations, Health and the charging contract/simulator; `src/integrations/social/` verifies Google tokens. `src/main.ts` and `src/app.module.ts` remain entry points. Charging has no HTTP controller yet.

The [Auth and User API contract](docs/AUTH-CONTRACT.md) and [Customer discovery API contract](docs/CUSTOMER-API.md) list implemented `/api/v1` endpoints. JWT protection is global with explicit `@Public()` routes. Google ID tokens are verified server-side; existing users must sign in before linking a Google identity. Apple and Facebook login are deferred. OTP delivery remains unavailable until a real SMS/email provider adapter and credentials are configured. Organization dashboards, charging HTTP APIs, payments, OCPP and OCPI APIs are not implemented.

REST responses use `{ "success": true, "message": "Operation successful", "data": ... }` on success. Errors use `{ "success": false, "message": "...", "data": null, "error": { "code": "..." } }` with the original HTTP status. Public fields use camelCase. `GET /api/v1/users/me/sessions?page=1&limit=20&sortBy=createdAt&sortOrder=desc` returns paginated `meta`; `platform` filters sessions. Logout and session revocation return HTTP 200 with `data: null`; account closure returns HTTP 202. Health endpoints retain raw health payloads. See `/api/docs` for DTOs.

Verification commands: `npx prisma validate`, `npm run typecheck`, `npm run build`, `npm run test:auth`, and `npm run test:charging`. GitHub Actions also migrates disposable PostGIS databases and runs HTTP, RLS and financial integration checks, including `DB_VERIFY_DATABASE=ev_charger_customer_verify npx tsx scripts/verify-customer-http.ts`. Each local integration script requires its named disposable database; never point it at the main application database.
