# EV Charging backend

Step 1 foundation for the global EV charging platform. This is one NestJS/Fastify application. OCPP Gateway logic will live behind an internal module boundary when implemented; worker functionality can run inside the same deployment initially. Independent gateway/worker processes, Redis/BullMQ and external OCPI APIs are later stages.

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

The first charging implementation slice defines the protocol-neutral adapter and session lifecycle in `src/charging/`, with a deterministic simulator harness. See [charging contract](docs/CHARGING-CONTRACT.md). Run `npm run test:charging` for the contract checks. Customer charging endpoints and persistence orchestration are not wired yet.

The [provider-neutral OTP boundary](docs/AUTH-CONTRACT.md) includes challenge hashing, expiry, rate limits and single-use verification. No auth HTTP endpoints are exposed until a delivery provider and session issuance are configured.
The session core now includes signed access tokens and rotating database-backed refresh tokens; HTTP auth wiring remains pending provider and secret configuration.
