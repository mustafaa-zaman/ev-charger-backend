# Platform Super Admin API

All routes are under `/api/v1/admin`, require a valid bearer JWT, and require an active user with an explicit system `SUPER_ADMIN` platform role. Organization ownership or membership does not grant platform access. Authorization is checked inside the same PostgreSQL transaction that sets the transaction-local platform RLS context.

List endpoints accept `page` (1–1,000,000), `limit` (1–100), `sortOrder` (`asc`/`desc`), and where meaningful `status` and `organizationId`. Unsupported filter combinations return `INVALID_ADMIN_FILTER`. Results use the global success envelope with `meta`. IDs in paths must be UUIDs. All amounts are decimal strings and all monetary records retain their stored ISO currency. Admin reads omit charger credentials, payment method tokens and private event payloads.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | /dashboard | Actual counts and recent charging sessions |
| GET | /stats | Actual platform counts |
| GET | /reports | Charging, station and settled-amount summaries |
| GET | /reports/charging | Session count and recorded energy by status |
| GET | /reports/stations | Station count by country and status |
| GET | /reports/revenue | Applied invoice settlement amounts by currency |
| GET | /users, /users/:id | User oversight |
| PATCH | /users/:id/status | Active/suspended transitions; own and privileged accounts protected |
| GET | /organizations, /organizations/:id | Organization oversight |
| PATCH | /organizations/:id/status | Active/suspended transitions |
| GET | /stations, /stations/:id | Station oversight |
| PATCH | /stations/:id/status | Active/inactive/maintenance transitions |
| GET | /chargers, /chargers/:id, /chargers/:id/status | Charger inventory and persisted connectivity evidence |
| POST | /chargers | Atomically register a device and hashed Basic Auth credential; optionally supply a password |
| POST/GET | /chargers/:id/credentials | Issue a new credential or list credential metadata only |
| POST | /chargers/:id/credentials/:credentialId/rotate | Atomically revoke and replace one active credential |
| POST | /chargers/:id/credentials/:credentialId/revoke | Revoke a credential |
| POST | /chargers/:id/commission, /chargers/:id/decommission | Enable or safely disable WSS admission |
| GET | /charging/sessions, /charging/sessions/:id | Recorded charging history |
| POST | /charging/sessions/:id/reconcile-pending-start | Super Admin verified no-transaction resolution for an uncertain start or a historical cancelled/failed start with an unresolved alert; requires `evidenceReference` and ISO `observedAt`, a current connected charger and later OCPP Available evidence; appends an audit record and resolution event without deleting the original alert |
| GET | /payments, /wallet/transactions, /invoices | Recorded finance data only |
| GET | /reviews | Review moderation queue |
| PATCH | /reviews/:id/status | Publish or reject a review |
| GET | /support/tickets, /support/tickets/:id | Support oversight |
| PATCH | /support/tickets/:id | Change ticket status |
| POST | /support/tickets/:id/messages | Customer-visible admin reply |
| GET | /audit-logs | Recorded audit metadata |
| GET/POST | /platform-settings | List/create country and currency scoped defaults |
| GET/PATCH | /platform-settings/:id | Inspect/update nullable default fields |
| GET/PATCH | /organizations/:id/billing-settings | Effective billing and reservation values with source; set or reset nullable overrides |
| GET/POST | /tariffs | List/create organization tariffs |
| GET/PATCH | /tariffs/:id | View/update tariff; price updates create an immutable new version |
| PATCH | /tariffs/:id/status | Activate/deactivate a tariff |
| GET/POST | /tariffs/assignments | List/create station, EVSE or connector assignments |
| PATCH/DELETE | /tariffs/assignments/:id | Update/remove an assignment |

Platform settings are keyed by ISO country/currency; no row is seeded. A nullable field inherits independently. An organization override set to `false` or `0` is explicit; resetting it to `null` resumes inheritance. A platform update changes only future effective values and never edits issued session tariff snapshots. Charging price resolution is connector → EVSE → station → organization default tariff → organization rate → platform rate. Assignment rows contain exactly one resource target; parent relationships are validated before insert. Cross-organization tariff references are rejected by composite foreign keys. Tax remains 0% for launch billing until regional rules are approved. The new additive migration is proposed for owner review and must not be run on production without approval.
New Admin-created organizations start with reservations enabled explicitly; station policy, hardware capability and a confirmed booking are still checked separately. Organization reservation and cancellation fee overrides apply to an organization-level reservation policy. An explicit station policy retains its station-specific fees. Without a policy row, applicable platform timing and fee defaults provide the effective policy.

Status changes and admin replies create audit log rows in the same database transaction. Suspending a user revokes active sessions. Charger status becomes `UNKNOWN` when heartbeat or connector evidence is stale. Reports return empty arrays for absent data. The revenue route reports **applied invoice settlements**, not gross sales, net revenue or cash received. It does not infer payment success or issue invoices.

Charger registration accepts `stationId`, globally unique `identity`, `protocolVersion` (`1.6J` or `2.0.1`), optional `manufacturer`, `model`, and optional `password` (16–128 printable ASCII characters). If omitted, a unique 32-byte random password is generated. The creation response returns the new device ID, WSS URL, subprotocol, security profile 2, Basic Auth username, and generated password once. An administrator can issue credentials for an existing charger without duplicating the device. Rotation and revocation reject active charging sessions. Credential metadata reads never include a password or hash. Commissioning requires an active station and organization and a currently valid hashed credential. A charger must be mapped to its real EVSE and connector numbers and have hardware capabilities verified before charging commands. Super Admin role assignment is a trusted deployment/database administration step; no public self-elevation API exists.

Verification: `DB_VERIFY_DATABASE=ev_charger_customer_verify_<suffix> npx tsx scripts/verify-customer-http.ts` against a freshly migrated disposable database. The script covers customer and admin role denial, RLS, moderation, status transitions, session revocation, audit rows and Swagger paths.
