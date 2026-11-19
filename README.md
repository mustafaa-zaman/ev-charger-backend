# EV Charging backend

NestJS/Fastify backend for the global EV charging platform. Auth and User HTTP APIs, the database schema and a charging contract/simulator are implemented. OCPP Gateway logic will live behind an internal module boundary when implemented; worker functionality can run inside the same deployment initially. Independent gateway/worker processes, Redis/BullMQ and external OCPI APIs are later stages.

## Local setup

Requires Node.js 20.19+ and PostgreSQL with PostGIS. Copy `.env.example` to `.env` and set separate non-owner application (`DATABASE_URL`) and migration (`MIGRATION_DATABASE_URL`) credentials. The local development database uses a dedicated `ev-charger-db` container and persistent `ev-charger-pgdata` volume on port 55432. The initial migration creates PostGIS, citext, btree_gist and the approved domain schema.

```sh
npm install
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

`DATABASE_URL` is mandatory in production. `CORS_ORIGINS` is a comma-separated list of allowed browser origins. The default is no cross-origin browser access. Do not use the example password in any shared environment.

Database models are grouped in `prisma/models/`; migrations are centralized in `prisma/migrations/`. Apply pending migrations with `npx prisma migrate deploy` using the migration URL. Business APIs remain a later stage.

The first charging implementation slice defines the protocol-neutral adapter and session lifecycle in `src/modules/charging/`, with a deterministic simulator harness. See [charging contract](docs/CHARGING-CONTRACT.md). Run `npm run test:charging` for the contract checks. Customer charging endpoints and persistence orchestration are not wired yet.

Source layout: `src/config/` holds environment configuration; `src/common/` holds shared API responses, interceptors and filters; `src/database/` holds the global Prisma module/service; `src/modules/` holds Auth, Users, Health and the charging contract/simulator; `src/integrations/social/` verifies external identity tokens. `src/main.ts` and `src/app.module.ts` remain the entry points. Only implemented modules are present; charging has no HTTP controller yet.

The [Auth and User API contract](docs/AUTH-CONTRACT.md) covers OTP, Google/Apple mobile identity tokens, rotating sessions and protected profile endpoints. OTP delivery stays unavailable until a real provider is configured; missing auth keys or social client IDs fail closed. The charging and station APIs remain future stages.

Auth and User REST responses use `{ "success": true, "message": "Operation successful", "data": ... }` on success. Errors use `{ "success": false, "message": "...", "data": null, "error": { "code": "..." } }` with the original HTTP status. `GET /api/v1/users/me/sessions?page=1&limit=20` adds `meta` with `page`, `limit`, `total` and `totalPages` (maximum limit 100). Logout and session revocation return HTTP 200 with `data: null`; account closure returns HTTP 202. Health endpoints retain their raw health payloads. See `/api/docs` for request and response DTOs.

Verification commands: `npx prisma validate`, `npm run typecheck`, `npm run build`, `npm run test:auth`, and `npm run test:charging`. Database and HTTP integration scripts in `scripts/` require their named disposable databases; never point them at the main application database.
