# EV Charging backend

Step 1 foundation for the global EV charging platform. This is one NestJS/Fastify application. OCPP Gateway logic will live behind an internal module boundary when implemented; worker functionality can run inside the same deployment initially. Independent gateway/worker processes, Redis/BullMQ and external OCPI APIs are later stages.

## Local setup

Requires Node.js 20.19+ and PostgreSQL with PostGIS. Copy `.env.example` to `.env` and set a local PostgreSQL URL. In the target database, enable PostGIS with `CREATE EXTENSION IF NOT EXISTS postgis;`. No domain tables or migrations exist yet.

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

Step 2 database models/migrations and business APIs are intentionally absent pending approval.
