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
| GET/PATCH/DELETE | /stations/:id/closures, /stations/:id/closures/:closureId | List closures; edit or remove future closures; edit or end active closures early |
| PATCH | /stations/:id/status | Active/inactive/maintenance transitions |
| GET | /chargers, /chargers/:id, /chargers/:id/status | Charger inventory and persisted connectivity evidence |
| PATCH | /chargers/:id | Edit manufacturer and model only |
| GET | /chargers/:id/capabilities | Persisted capability key, support flag and verification time |
| POST/PATCH | /chargers/:id/connectors, /chargers/:id/connectors/:connectorId | Provision connector or edit its specification |
| POST | /chargers | Atomically register a device and hashed Basic Auth credential; optionally supply a password |
| POST/GET | /chargers/:id/credentials | Issue a new credential or list credential metadata only |
| POST | /chargers/:id/credentials/:credentialId/rotate | Atomically revoke and replace one active credential |
| POST | /chargers/:id/credentials/:credentialId/revoke | Revoke a credential |
| POST | /chargers/:id/commission, /chargers/:id/decommission | Enable or safely disable WSS admission |
| GET | /charging/sessions, /charging/sessions/:id | Recorded charging history |
| POST | /charging/sessions/:id/stop | Request remote Stop for an active session with `{idempotencyKey,reason}`; returns `{sessionId,commandId,status:"STOP_REQUESTED"}` (201). A command acknowledgement does not prove physical stop. |
| POST | /charging/sessions/:id/force-close | Fail a stuck CHARGING or STOP_REQUESTED session with `{reason}` only when disconnected or fresh current-connection Available evidence exists; returns `{sessionId,status:"FAILED",failureCode:"OPERATOR_FORCE_CLOSED"}` (201). No final meter or invoice is invented. |
| POST | /reservations/:id/cancel | Waive and cancel a pending or confirmed booking with `{reason}`; returns `{reservationId,status:"CANCELLED",commandId?}` (201). Collected refundable fees go to the customer wallet. |
| POST | /charging/sessions/:id/reconcile-pending-start | Super Admin verified no-transaction resolution for an uncertain start or a historical cancelled/failed start with an unresolved alert; requires `evidenceReference` and absolute `observedAt` with `Z` or explicit UTC offset, a current connected charger and later OCPP Available evidence; appends an audit record and resolution event without deleting the original alert |
| GET | /payments, /wallet/transactions, /invoices | Recorded finance data only |
| GET | /payments/:id, /invoices/:id | Read-only payment and invoice detail |
| GET | /qr, /qr/:id | Filtered QR inventory and metadata without token or hash |
| GET | /reviews | Review moderation queue |
| PATCH | /reviews/:id/status | Publish or reject a review |
| GET | /support/tickets, /support/tickets/:id | Support oversight |
| PATCH | /support/tickets/:id | Change ticket status |
| POST | /support/tickets/:id/messages | Customer-visible admin reply |
| GET | /audit-logs | Recorded audit metadata |
| GET/POST | /platform-settings | List/create country and currency scoped defaults |
| GET/PATCH | /platform-settings/:id | Inspect/update nullable default fields |
| GET/PATCH | /organizations/:id/billing-settings | Effective billing and reservation values with source; set or reset nullable overrides |
| GET/PATCH | /organizations/:id/commission | Read or set the commission rate for invoices issued from now on |
| GET | /finance/organizations | Commission rate, current month and balance per organization |
| GET | /finance/entries, /finance/entries/:id | Organization financial entries; `type=PAYOUT` is the payout history |
| GET | /finance/stations | Collections, commission and earnings by station |
| GET | /finance/unreconciled | Collected invoices without an organization entry |
| GET/POST | /finance/statements | List statements or finalize one completed month |
| GET | /finance/statements/preview, /finance/statements/:id | Open month; statement with payouts and eligible amount |
| GET | /finance/statements/:id/export | CSV download |
| POST | /finance/statements/:id/payout | Record a bank transfer that was already completed |
| POST | /finance/payouts/:id/reversal | Reverse a returned, failed or wrongly recorded payout |
| GET/POST | /tariffs | List/create organization tariffs |
| GET/PATCH | /tariffs/:id | View/update tariff; price updates create an immutable new version |
| PATCH | /tariffs/:id/status | Activate/deactivate a tariff |
| GET/POST | /tariffs/assignments | List/create station, EVSE or connector assignments |
| PATCH/DELETE | /tariffs/assignments/:id | Update/remove an assignment |

Platform settings are keyed by ISO country/currency; a row is created for each existing or newly created organization pair. The Super Admin setting maxUnpaidChargingSessions defaults to 2 and accepts 1 through 100. A nullable field inherits independently. An organization override set to `false` or `0` is explicit; resetting it to `null` resumes inheritance. A platform update changes only future effective values and never edits issued session tariff snapshots. Charging price resolution is connector → EVSE → station → organization default tariff → organization rate → platform rate. Assignment rows contain exactly one resource target; parent relationships are validated before insert. Cross-organization tariff references are rejected by composite foreign keys. Billing uses the effective organization or platform tax rate and inclusive setting; configure 0% explicitly when required. Previously issued invoices retain their stored totals.
New Admin-created organizations start with reservations enabled explicitly; station policy, hardware capability and a confirmed booking are still checked separately. Organization reservation and cancellation fee overrides apply to an organization-level reservation policy. An explicit station policy retains its station-specific fees. Without a policy row, applicable platform timing and fee defaults provide the effective policy.

Station reservation policy writes require `maxAdvanceDays` from 1 through 365, matching platform settings. Existing stored policies are not changed.

Status changes and admin replies create audit log rows in the same database transaction. Suspending a user revokes active sessions. Charger status becomes `UNKNOWN` when heartbeat or connector evidence is stale. Reports return empty arrays for absent data. The revenue route reports **applied invoice settlements**, not gross sales, net revenue or cash received. It does not infer payment success or issue invoices.

Charger registration accepts `stationId`, globally unique `identity`, `protocolVersion` (`1.6J` or `2.0.1`), optional `manufacturer`, `model`, and optional `password` (16–128 printable ASCII characters). If omitted, a unique 32-byte random password is generated. The creation response returns the new device ID, WSS URL, subprotocol, security profile 2, Basic Auth username, and generated password once. An administrator can issue credentials for an existing charger without duplicating the device. Rotation and revocation reject active charging sessions. Credential metadata reads never include a password or hash. Commissioning requires an active station and organization and a currently valid hashed credential. A charger must be mapped to its real EVSE and connector numbers and have hardware capabilities verified before charging commands. Super Admin role assignment is a trusted deployment/database administration step; no public self-elevation API exists.

Credential creation and rotation accept optional `validUntil` as an absolute datetime with `Z` or an explicit UTC offset. Tariff assignment creation and update use the same format for `validFrom` and `validTo`; assignment update keeps explicit `null` to clear a boundary. All returned absolute instants are UTC. Offset-less or invalid instants return 400 without changing the response shape.

Verification: `DB_VERIFY_DATABASE=ev_charger_customer_verify_<suffix> npx tsx scripts/verify-customer-http.ts` against a freshly migrated disposable database. The script covers customer and admin role denial, RLS, moderation, status transitions, session revocation, audit rows and Swagger paths.

## Management detail contracts

All paths in this section use `/api/v1/admin` and require `SUPER_ADMIN`. Responses use the normal `{success,message,data}` envelope; list responses also include `meta`. UUID path values, invalid bodies and unknown fields return 400; absent resources return 404; authentication or role failure returns 401/403. Conflict checks return 409 with the domain error code. Writes append an audit row in the same transaction.

- `POST /chargers/:id/evses` accepts `evseUid` (1–100 characters, unique per charger) and `numericId` (1–9999, unique per charger; a repeated number returns 409 `EVSE_MAPPING_CONFLICT`). For OCPP 2.0.1 it is the charger's own EVSE ID. OCPP 1.6J has no EVSE ID on the wire, so it is an internal number: create one EVSE for each output that can charge independently, and place connectors that share one output under the same EVSE, because one EVSE allows one session at a time and no overlapping bookings. For a 1.6J charger with three independent outputs, create `numericId` 1, 2 and 3 and add `connectorNumber` 1, 2 and 3 to them respectively. A 1.6J `connectorNumber` stays unique across the whole charger (409 `CONNECTOR_MAPPING_CONFLICT`).
- `POST /chargers/:id/connectors` accepts `evseId` (UUID), `connectorNumber` (1–100), `standard` (see [connector standards](CUSTOMER-API.md#connector-standards); any other value returns 400), `powerType` (`AC_1_PHASE`, `AC_3_PHASE`, `DC`), and optional `maxPowerKw` (positive decimal, at most 8 integer and 4 fractional digits; JSON number or decimal string). It returns `{id,deviceId,evseId,status,maxPowerKw}`; omitted power returns `null`. `PATCH /chargers/:id/connectors/:connectorId` accepts any nonempty subset of `standard`, `powerType`, `maxPowerKw` and returns `{id,deviceId,evseId,standard,powerType,maxPowerKw}`. Physical connector number and EVSE mapping cannot change. Another spelling of the same standard is not a change. A changed `standard` or `powerType` is rejected during active work or relevant PENDING/SENDING commands (409). An ACKNOWLEDGED command with finished linked work does not block. An UNKNOWN command without a linked session/reservation remains blocked until existing reconciliation evidence resolves it; a physically completed linked session is sufficient. Changing only `maxPowerKw` remains available.
- `PATCH /chargers/:id` accepts a nonempty subset of `manufacturer` and `model` (1–120 characters) and returns `{id,manufacturer,model}`. `GET /chargers/:id/capabilities` returns `{chargerId,capabilities:[{capabilityKey,isSupported,verifiedAt}]}`. An absent key is absent from the array; `verifiedAt:null` means unverified, and `isSupported:false` is unsupported. The existing capability POST remains authoritative for verification.
- `GET /qr` accepts `page`, `limit`, `sortOrder`, `organizationId`, `stationId`, `evseId`, `connectorId`, and `status` (`ACTIVE` or `REVOKED`). Each item and `GET /qr/:id` return `{id,organizationId,stationId,evseId,connectorId,status,issuedAt,updatedAt,revokedAt}`. Neither endpoint returns the stored hash or one-time code. Existing issue/rotate responses alone return the new plaintext code once.
- `GET /stations/:id` retains its fields and adds `openingType`, `hours` (`id`, `dayOfWeek`, nullable `opensAt`/`closesAt` as local `HH:mm:ss`, `isClosed`, nullable `validFrom`/`validUntil` as `YYYY-MM-DD`), `closures` (`id`, `startsAt`, `endsAt`, `reason`, `createdAt`, `updatedAt` as ISO instants), and nested `chargers[].evses[].connectors[]` with saved power and freshness-adjusted status. `GET /stations/:id/closures` accepts only `page` (default 1) and `limit` (default 20, maximum 100), returning closure items `{id,stationId,startsAt,endsAt,reason,createdAt,updatedAt,createdByUserId}` in `data` with `meta`; order is `startsAt DESC, id ASC`. `PATCH /stations/:id/closures/:closureId` accepts a nonempty subset of ISO `startsAt`, `endsAt` and `reason`; an active closure may change its reason or end later than now, but its start is fixed. Extending it checks PENDING, CONFIRMED and ACTIVE reservations. `DELETE` removes a future closure and returns `{id,stationId,deleted:true}`; for an active closure it retains the row, ends it now and returns `{id,stationId,ended:true}`. Ended closures return 409 `CLOSURE_HISTORICAL`. POST and changed future PATCH intervals overlapping PENDING, CONFIRMED or ACTIVE reservations return 409 `CLOSURE_BOOKING_CONFLICT`. Closure POST permits valid historical ranges. Closure POST requires `Z` or an explicit UTC offset on both instants.

`PATCH /organizations/:id/verify` requires `legalName` and accepts optional `registrationNumber` (2–100 nonblank characters). Omitting the number retains a saved value; audit rows contain only `registrationNumberSet` booleans. Initial activation requires a legal name and returns `ORGANIZATION_VERIFICATION_REQUIRED` when absent.
- `GET /invoices/:id` returns organization/customer/session/reservation references, number, status, currency, six-decimal monetary totals and item amounts, settlements, credit notes, exact outstanding amount and timestamps. Quantity and tax-rate precision retain their existing values. `GET /payments/:id` returns customer/organization/intent references, provider IDs, status, authorized/captured amounts, currency, associated wallet/session/reservation references, refund metadata and timestamps. These reads do not call the provider or modify finance; credentials, signatures, raw provider payloads and payment method tokens are excluded.

`GET` and `PATCH /organizations/:id/billing-settings` return `reservationRequiredSource` alongside the other inheritance source fields. Admin management list query parameters are documented per endpoint in Swagger: unsupported `status` or `organizationId` parameters are rejected, not silently applied.

Commission and `/finance` routes follow the same envelope, pagination and error rules; only the CSV export returns a file instead of the envelope. Fields, error codes and examples are in [organization finance](ORGANIZATION-FINANCE.md).

The additive finance RLS policy grants verified platform transactions SELECT on all existing credit notes, including charging invoice credits, so the detail outstanding amount matches the stored settlements and credits. It grants no write permission. Separate UPDATE and DELETE closure policies retain the existing platform-admin-only RLS boundary; organization closure policies retain the existing `org.stations.manage` predicate.
