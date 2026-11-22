# Security audit results — current verified slice

This is an interim report, not a release sign-off. The full adversarial security audit requested for every route is incomplete.

| Evidence | Result |
| --- | --- |
| Registered REST routes enumerated from Nest OpenAPI | 101 |
| Protected routes tested with anonymous requests | 81/81 denied with 401 |
| Platform admin routes tested with a customer token | 30/30 denied with 403 |
| Financial/database checks on a clean migrated PostGIS database | 68 passed, including concurrent capture and invoice settlement attempts |
| Prisma transaction-local RLS context checks | 6 passed |
| Auth HTTP, OTP, session-token and OCPP WebSocket integration scripts | Passed on separate disposable databases |
| Prisma validation, typecheck, lint, build, focused unit/protocol coverage and dependency audit | Passed |
| Development startup, health and Swagger check | Passed outside the file-watcher-restricted sandbox |
| Disposable migration run | 13 migrations applied successfully |
| Customer/admin HTTP integration suite | Passed on a separate clean database |
| Seeded invalid payment amounts | 30/30 rejected with unchanged finance state (`fast-check` seed `20261120`) |
| Route rows with explicit A/B ownership evidence | 33; owner controls and attacker outcomes asserted |
| Route rows with explicit malicious/negative input evidence | 37; affected state checked |
| Full per-route adversarial, stateful and property-based gate | BLOCKED |
| Latest observed GitHub Actions status before this change | [`4c99d12` passed](https://github.com/mustafaa-zaman/ev-charger-backend/actions/runs/44688153916) |

Confirmed and fixed in this slice:

1. Admin role checks previously ran after request DTO validation. A customer could receive admin-only validation details (400) before a 403. `AdminAccessGuard` now checks the explicit active platform role before DTO pipes; every admin route has a regression assertion.
2. Multiple captured provider attempts under one payment intent could exceed the intent amount. A database trigger now locks the parent intent and caps cumulative captures; it also prevents reducing the intent amount below captures. The disposable financial test rejects a second over-cap capture and accepts a zero-capture failed retry.
3. `effect` 3.20.0 in the Prisma dependency chain had a High ReDoS advisory in the npm audit result. The lockfile now overrides it to 3.22.1; `npm ci` reported zero vulnerabilities. CI runs the production dependency audit.
4. A NUL character in station search input could reach PostgreSQL and surface as HTTP 500. A shared request pipe now rejects NUL characters with `INVALID_INPUT_CHARACTERS` and HTTP 400. The customer HTTP suite verifies the error and that station records remain unchanged.

Remaining risks: route-specific ownership and side-effect checks are incomplete; charging and reservation write paths remain unavailable; OCPP transaction conformance, real hardware interoperability, payment provider, invoice issuance and document storage integrations remain unverified/unavailable. Test counts for unrelated existing scripts are not summed here because they do not emit assertion counts. No claim of full security or production readiness is made.

The suspected invoice-settlement cumulative source-allocation issue was tested separately from the payment-intent cap. Concurrent 60 + 60 allocations against an 80-unit invoice produced one success and one database rejection; the final total was 60. Reusing the successful payment source was rejected, and the total stayed 60. No invoice-settlement defect was confirmed in this reproduction, so no additional migration was added.
