# Testing strategy and current gate

Follow the canonical [backend instructions](../AGENTS.md) and [engineering standards](ENGINEERING-STANDARDS.md). Run database integration tests only on disposable databases after checking both runtime and migration URLs. The CI workflow uses isolated databases and a non-owner runtime role; local unit, typecheck, lint and OpenAPI checks do not establish database behavior or physical hardware compatibility.

Tests use freshly migrated disposable PostgreSQL/PostGIS databases. The CI workflow creates separate databases for auth HTTP, OTP, session tokens, customer/admin HTTP, OCPP WebSocket, and database/RLS checks. Test fixtures and in-process OTP delivery doubles are confined to verification scripts.

Run `npm ci`, `npx prisma validate`, `npm run typecheck`, `npm run lint`, `npm run build`, the package test scripts, and the disposable database verification scripts listed in `.github/workflows/ci.yml`. The route inventory is generated from Nest's actual OpenAPI document by `scripts/verify-customer-http.ts`. Its checked-in output is [SECURITY-TEST-MATRIX.md](SECURITY-TEST-MATRIX.md); CI checks that it stays in sync. The suite tests anonymous denial for every registered protected REST route and customer denial for every platform admin route. A new public route must be explicitly added to the public inventory.

The existing HTTP scripts also exercise selected happy paths, cross-user reads/writes, validation, disabled external actions, response envelopes, and live session SSE. `scripts/verify-database.mjs` checks financial and reservation constraints and non-owner RLS. `scripts/verify-ocpp-websocket.ts` exercises current protocol transport. `npm audit --omit=dev --audit-level=high` is a CI dependency gate.

The customer HTTP suite includes A/B ownership scenarios with a permitted owner request, denied attacker request, targeted row snapshots, and audit/financial/command/message side-effect counts. Its payment amount property test uses `fast-check` with seed `20261120` and 30 runs so failures reproduce. The financial suite tests parallel attempts to exceed both a payment intent and an invoice allocation limit. Exact route evidence is generated into the matrix; unproven cells remain empty.

The full requested release gate remains incomplete. Route-specific ownership, cross-tenant, mutation side effects, concurrency, recovery, and property-based coverage are not comprehensive. The matrix records only assertions proven by its generator and marks the full gate BLOCKED. No result here establishes production readiness.
