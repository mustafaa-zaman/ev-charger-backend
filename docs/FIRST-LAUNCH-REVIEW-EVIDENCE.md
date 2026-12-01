# First launch review evidence — GitHub Issue #7, existing PR #6

**Source:** [Issue #7](https://github.com/mustafaa-zaman/ev-charger-backend/issues/7)
**Draft PR:** [#6](https://github.com/mustafaa-zaman/ev-charger-backend/pull/6)
**Branch:** `feat/ocpp-transaction-evidence-foundation-20261123`
**Merge:** owner-only manual action. No production deployment or migrations authorized.

## Database architecture lock

The existing `reservations`, `reservation_policies`, `reservation_events`, `charging_sessions`, `invoices`, `invoice_items`, `invoice_settlements`, `credit_notes`, `wallets`, `wallet_transactions`, `payment_intents` and `outbox_events` remain authoritative. `invoices.reservation_id`, `charging_sessions.reservation_id`, `payment_intents.reservation_id` and `wallet_transactions.reservation_id` are preserved. No new reservation, wallet, invoice, payment or notification business table was created.

**Migration inventory (review before staging deploy):**

| Migration | Purpose | New table for finance/reservations? |
| --- | --- | --- |
| `20261123001000_ocpp16_transaction_sequence` | Protocol transaction identifier and ordering support | No |
| `20261123002000_invoice_draft_rls` | RLS policy to allow authorized internal invoice draft items | No |
| `20261123003000_ocpp_connection_leases` | OCPP-only distributed socket ownership/epochs | No; infrastructure lease table |
| `20261123004000_ocpp201_transaction_sequences` | OCPP-only durable transaction seqNo tracking | No; protocol metadata table |
| `20261123005000_reservation_station_policy_override` | Adds station_id/slots/cancellation/no-show fields and two partial unique indexes on the **existing reservation_policies** | No |
| `20261123006000_reservation_credit_note_rls` | Restrictive internal RLS SELECT/INSERT for existing reservation-linked credit_notes | No |
| `20261123007000_reservation_relevant_time_index` | EVSE/end-time booking lookup index on existing reservations | No |
| `20261128001000_credit_note_cumulative_cap` | Reject cumulative credits above invoice total and make issued credit notes immutable | No |
| `20261128003000_admin_configuration_child_rls` | Verified platform-admin policies for station hours/closures and tariff child writes | No |

Run `npx prisma migrate deploy` **only on isolated staging** after owner reviews migration SQL and backups. Reverting schema indexes requires data-aware migration; never drop existing overrides or business data without an approved rollback plan.

## Reservation and billing behavior

Customer slot discovery checks public access, station-local IANA timezone, opening schedule, closures, active charging/booking exclusions, hardware heartbeat/commissioning and verified ReserveNow/CancelReservation capability. Booking creates PENDING + immutable station policy snapshot + encrypted outbound ReserveNow and event/outbox. A hardware Accepted response confirms; Rejected/UNKNOWN does not. Cancellation/no-show/expiry records events, revokes unused tokens, and uses existing CreditNote for policy adjustments.

FREE => no positive reservation invoice. PAID => exactly one invoice and invoice item linked through `invoices.reservation_id`, 0% temporary tax, amount shown as wallet `outstandingBills`; spendable wallet and settlement/payment ledger unchanged. Physically completed charging receives a **separate** energy invoice. `charging_sessions.reservation_id` links charged usage with the original booking. Direct charging remains possible where reservation policy allows.

Invoice PDF rendering uses the supplier identity captured in the original reservation invoice or charging tariff snapshot, not current organization data or current settlement state. Legacy issued rows without that supplier snapshot return `INVOICE_DOCUMENT_UNAVAILABLE` until their historical details are verified and restored. Cumulative credit notes cannot exceed the original invoice total; existing overcredited data stops the additive migration for reconciliation. Existing globally unique payment/wallet settlement-source indexes and immutable settlement trigger prevent a source from funding more than one invoice; the disposable database test asserts those indexes.

Customer in-app status history and notifications are served from the **existing reservation_events**, with a one-time pre-arrival reminder plus durable outbox event; there is **no new notifications table**. Read/unread flags, external email/push delivery receipts and retention are not persisted without an approved schema extension. The worker must never assert external delivery success without a real provider response.

## Test and release status

The 12-finding [OCPP final audit matrix](OCPP-REFERENCE-COVERAGE.md#final-audit-of-pr-6-transaction-handling) links the corrected source, protocol comparison, regression scenario, result and code commit `7657794f8fcaf5e6616b48beb2be2ff548ab8464`. Fresh disposable PostGIS runs passed `verify-ocpp-websocket.ts`, `verify-charging-evidence.ts` and `verify-reservations.ts`; Prisma validation, typecheck, lint, build and focused OCPP unit tests passed locally. The OCPP suite includes a retransmission that repairs a deliberately removed 2.0.1 sequence marker. GitHub CI on the final documentation head must still be checked separately. No real charger was used.

Automated CI checks TypeScript, lint, build, schema/migrations, API route auth/RLS, OCPP 1.6J/2.0.1 real WebSocket simulation, free/paid station booking, ReserveNow/CancelReservation Accepted/Rejected/UNKNOWN, overlap races, charging reservation_id, exactly-one reservation/charging invoice, wallet debt, cancellation credit-note, command fencing and zero fake payment/wallet ledger movement. **Check CI on the exact PR head**; previous passing commits are not proof of later edits. The generated security matrix labels many routes BLOCKED for **individual deep ownership/negative-input coverage**, even if registration/basic role checks pass.

Security SQA regression additions verify the connected Super Admin organization/station/charger/EVSE/connector/QR/tariff path, forbidden cross-organization links, protected write denials against full-table digests, mass assignment, invalid UUIDs, bounded fees, ISO weekday 1–7 and customer inability to write station hours through RLS. The station-hours and tariff-child policy migration is required before those Admin writes work; older migrated databases returned a server error. OCPP 1.6 remote stop now validates positive numeric transaction IDs consistently. These checks improve coverage but do not, by themselves, clear every route in `SECURITY-TEST-MATRIX.md`.

The customer charging start and reservation creation paths now enforce the selected vehicle's user-declared connector standard and AC/DC type against the actual chosen port. Their platform-side transactions set the caller's transaction-local user identity only for owner-only vehicle/connector reads; previously RLS hid valid vehicles, making those paths fail with 404 whenever a vehicle was supplied. Incompatible or undeclared connectors are rejected before a session, booking or command is written; an omitted vehicle remains allowed by the existing API contract. Disposable HTTP tests cover a compatible vehicle as the control and incompatible/cross-user selections as denials.
When an EVSE has multiple ports, reservation creation selects an available compatible connector instead of rejecting the booking because its first port differs from the vehicle declaration. The HTTP journey verifies a DC vehicle selects the second CCS2 port.

The disposable reservation suite additionally exercises real authenticated HTTP slot discovery, booking, overlapping User B denial, owner-only detail/cancellation, charger Accepted transition and cancellation completion. The concurrently submitted QR rotation test proves one successor, one audit entry and one outbox event. These use synthetic fixtures only in automated tests.

No claim of production readiness: physical charger make/model/firmware, TLS/WSS staging cluster, electrical emergency-stop, payment collection/credit-risk limits, tax compliance, archive delivery, on-call alerting and backup/PITR restore need operator evidence and signoff. Card provider integration, CPO self-service and OCPI are deferred.

## Error-code and state references

Booking: `INVALID_BOOKING_RANGE`, `POLICY_SLOT_CONFLICT`, `RESERVATIONS_DISABLED`, `RESERVATION_SLOT_UNAVAILABLE`, `IDEMPOTENCY_CONFLICT`, `RESERVATION_OUTCOME_UNKNOWN`, `RESERVATION_NOT_CANCELLABLE`, `STATION_UNAVAILABLE`. Charging: `EVSE_BUSY`, `STATION_ACCESS_DENIED`, `RESERVATION_REQUIRED`, `RESERVATION_PENDING`, `RESERVATION_RESOURCE_CONFLICT`, `RESERVATION_TOKEN_EXPIRED`. Command status: PENDING → SENDING → ACKNOWLEDGED/REJECTED or UNKNOWN; reservation status: PENDING → CONFIRMED → ACTIVE → COMPLETED, or CANCELLED / EXPIRED / NO_SHOW according to confirmed charger results, accepted cancellation and snapped policy. UNKNOWN never automatically becomes confirmed.

## Registered HTTP endpoint inventory

This is extracted from the actual OpenAPI route-security matrix. **Registered is not synonymous with individually E2E-certified**. Authentication/role information follows that matrix.

### `admin` (52 routes)

| Method | Route | Access |
| --- | --- | --- |
| GET | `/api/v1/admin/dashboard` | JWT SUPER_ADMIN |
| GET | `/api/v1/admin/stats` | JWT SUPER_ADMIN |
| GET | `/api/v1/admin/ocpp/operations` | JWT SUPER_ADMIN |
| GET | `/api/v1/admin/reports` | JWT SUPER_ADMIN |
| GET | `/api/v1/admin/reports/charging` | JWT SUPER_ADMIN |
| GET | `/api/v1/admin/reports/stations` | JWT SUPER_ADMIN |
| GET | `/api/v1/admin/reports/revenue` | JWT SUPER_ADMIN |
| GET | `/api/v1/admin/users` | JWT SUPER_ADMIN |
| GET | `/api/v1/admin/users/{id}` | JWT SUPER_ADMIN |
| PATCH | `/api/v1/admin/users/{id}/status` | JWT SUPER_ADMIN |
| GET | `/api/v1/admin/organizations` | JWT SUPER_ADMIN |
| POST | `/api/v1/admin/organizations` | JWT SUPER_ADMIN |
| PATCH | `/api/v1/admin/organizations/{id}/verify` | JWT SUPER_ADMIN |
| PATCH | `/api/v1/admin/organizations/{id}/settings` | JWT SUPER_ADMIN |
| GET | `/api/v1/admin/stations` | JWT SUPER_ADMIN |
| POST | `/api/v1/admin/stations` | JWT SUPER_ADMIN |
| GET | `/api/v1/admin/stations/{id}` | JWT SUPER_ADMIN |
| PATCH | `/api/v1/admin/stations/{id}` | JWT SUPER_ADMIN |
| POST | `/api/v1/admin/stations/{id}/hours` | JWT SUPER_ADMIN |
| POST | `/api/v1/admin/stations/{id}/closures` | JWT SUPER_ADMIN |
| GET | `/api/v1/admin/chargers` | JWT SUPER_ADMIN |
| POST | `/api/v1/admin/chargers` | JWT SUPER_ADMIN |
| POST | `/api/v1/admin/chargers/{id}/commission` | JWT SUPER_ADMIN |
| POST | `/api/v1/admin/chargers/{id}/capabilities` | JWT SUPER_ADMIN |
| POST | `/api/v1/admin/chargers/{id}/evses` | JWT SUPER_ADMIN |
| POST | `/api/v1/admin/chargers/{id}/connectors` | JWT SUPER_ADMIN |
| POST | `/api/v1/admin/qr` | JWT SUPER_ADMIN |
| POST | `/api/v1/admin/qr/{id}/rotate` | JWT SUPER_ADMIN |
| POST | `/api/v1/admin/qr/{id}/revoke` | JWT SUPER_ADMIN |
| POST | `/api/v1/admin/tariffs` | JWT SUPER_ADMIN |
| POST | `/api/v1/admin/tariffs/assignments` | JWT SUPER_ADMIN |
| GET | `/api/v1/admin/organizations/{id}` | JWT SUPER_ADMIN |
| PATCH | `/api/v1/admin/organizations/{id}/status` | JWT SUPER_ADMIN |
| PATCH | `/api/v1/admin/stations/{id}/status` | JWT SUPER_ADMIN |
| GET | `/api/v1/admin/stations/{id}/reservation-policy` | JWT SUPER_ADMIN |
| PATCH | `/api/v1/admin/stations/{id}/reservation-policy` | JWT SUPER_ADMIN |
| GET | `/api/v1/admin/reservations` | JWT SUPER_ADMIN |
| GET | `/api/v1/admin/reservations/{id}` | JWT SUPER_ADMIN |
| GET | `/api/v1/admin/chargers/{id}` | JWT SUPER_ADMIN |
| GET | `/api/v1/admin/chargers/{id}/status` | JWT SUPER_ADMIN |
| GET | `/api/v1/admin/charging/sessions` | JWT SUPER_ADMIN |
| GET | `/api/v1/admin/charging/sessions/{id}` | JWT SUPER_ADMIN |
| GET | `/api/v1/admin/payments` | JWT SUPER_ADMIN |
| GET | `/api/v1/admin/wallet/transactions` | JWT SUPER_ADMIN |
| GET | `/api/v1/admin/invoices` | JWT SUPER_ADMIN |
| GET | `/api/v1/admin/reviews` | JWT SUPER_ADMIN |
| PATCH | `/api/v1/admin/reviews/{id}/status` | JWT SUPER_ADMIN |
| GET | `/api/v1/admin/support/tickets` | JWT SUPER_ADMIN |
| GET | `/api/v1/admin/support/tickets/{id}` | JWT SUPER_ADMIN |
| PATCH | `/api/v1/admin/support/tickets/{id}` | JWT SUPER_ADMIN |
| POST | `/api/v1/admin/support/tickets/{id}/messages` | JWT SUPER_ADMIN |
| GET | `/api/v1/admin/audit-logs` | JWT SUPER_ADMIN |

### `auth` (7 routes)

| Method | Route | Access |
| --- | --- | --- |
| POST | `/api/v1/auth/otp/request` | Public |
| POST | `/api/v1/auth/otp/verify` | Public |
| POST | `/api/v1/auth/social/nonce` | Public |
| POST | `/api/v1/auth/social` | Public |
| POST | `/api/v1/auth/social/link` | JWT |
| POST | `/api/v1/auth/refresh` | Public |
| POST | `/api/v1/auth/logout` | JWT |

### `chargers` (1 routes)

| Method | Route | Access |
| --- | --- | --- |
| GET | `/api/v1/chargers/{id}/status` | Public |

### `charging` (9 routes)

| Method | Route | Access |
| --- | --- | --- |
| POST | `/api/v1/charging/qr/resolve` | JWT |
| GET | `/api/v1/charging/sessions` | JWT |
| GET | `/api/v1/charging/sessions/{id}/meter-values` | JWT |
| GET | `/api/v1/charging/sessions/{id}/events` | JWT |
| GET | `/api/v1/charging/sessions/{id}/live` | JWT |
| GET | `/api/v1/charging/sessions/{id}/summary` | JWT |
| GET | `/api/v1/charging/sessions/{id}` | JWT |
| POST | `/api/v1/charging/sessions/start` | JWT |
| POST | `/api/v1/charging/sessions/{id}/stop` | JWT |

### `coupons` (1 routes)

| Method | Route | Access |
| --- | --- | --- |
| POST | `/api/v1/coupons/validate` | JWT |

### `health` (2 routes)

| Method | Route | Access |
| --- | --- | --- |
| GET | `/api/v1/health/live` | Public |
| GET | `/api/v1/health/ready` | Public |

### `invoices` (3 routes)

| Method | Route | Access |
| --- | --- | --- |
| GET | `/api/v1/invoices` | JWT |
| GET | `/api/v1/invoices/{id}/download` | JWT |
| GET | `/api/v1/invoices/{id}` | JWT |

### `payment-methods` (1 routes)

| Method | Route | Access |
| --- | --- | --- |
| GET | `/api/v1/payment-methods` | JWT |

### `payments` (3 routes)

| Method | Route | Access |
| --- | --- | --- |
| POST | `/api/v1/payments/intents` | JWT |
| GET | `/api/v1/payments/history` | JWT |
| GET | `/api/v1/payments/{id}` | JWT |

### `promotions` (1 routes)

| Method | Route | Access |
| --- | --- | --- |
| GET | `/api/v1/promotions` | Public |

### `reservations` (6 routes)

| Method | Route | Access |
| --- | --- | --- |
| GET | `/api/v1/reservations` | JWT |
| POST | `/api/v1/reservations` | JWT |
| GET | `/api/v1/reservations/notifications` | JWT |
| GET | `/api/v1/reservations/{id}` | JWT |
| GET | `/api/v1/reservations/{id}/events` | JWT |
| POST | `/api/v1/reservations/{id}/cancel` | JWT |

### `reviews` (2 routes)

| Method | Route | Access |
| --- | --- | --- |
| PATCH | `/api/v1/reviews/{id}` | JWT |
| DELETE | `/api/v1/reviews/{id}` | JWT |

### `stations` (15 routes)

| Method | Route | Access |
| --- | --- | --- |
| GET | `/api/v1/stations/nearby` | Public |
| GET | `/api/v1/stations/favorites` | JWT |
| GET | `/api/v1/stations` | Public |
| GET | `/api/v1/stations/{id}` | Public |
| GET | `/api/v1/stations/{id}/chargers` | Public |
| GET | `/api/v1/stations/{id}/connectors` | Public |
| GET | `/api/v1/stations/{id}/evses` | Public |
| GET | `/api/v1/stations/{id}/compatibility` | JWT |
| GET | `/api/v1/stations/{id}/availability` | Public |
| GET | `/api/v1/stations/{id}/tariffs` | Public |
| POST | `/api/v1/stations/{id}/favorite` | JWT |
| DELETE | `/api/v1/stations/{id}/favorite` | JWT |
| GET | `/api/v1/stations/{stationId}/reviews` | Public |
| POST | `/api/v1/stations/{stationId}/reviews` | JWT |
| GET | `/api/v1/stations/{stationId}/reservation-slots` | Public |

### `support` (4 routes)

| Method | Route | Access |
| --- | --- | --- |
| GET | `/api/v1/support/tickets` | JWT |
| POST | `/api/v1/support/tickets` | JWT |
| GET | `/api/v1/support/tickets/{id}` | JWT |
| POST | `/api/v1/support/tickets/{id}/messages` | JWT |

### `tariffs` (1 routes)

| Method | Route | Access |
| --- | --- | --- |
| GET | `/api/v1/tariffs/{id}` | Public |

### `users` (8 routes)

| Method | Route | Access |
| --- | --- | --- |
| GET | `/api/v1/users/me` | JWT |
| PATCH | `/api/v1/users/me` | JWT |
| DELETE | `/api/v1/users/me` | JWT |
| GET | `/api/v1/users/me/sessions` | JWT |
| DELETE | `/api/v1/users/me/sessions/{id}` | JWT |
| GET | `/api/v1/users/me/favorites` | JWT |
| POST | `/api/v1/users/me/favorites` | JWT |
| DELETE | `/api/v1/users/me/favorites/{stationId}` | JWT |

### `vehicles` (6 routes)

| Method | Route | Access |
| --- | --- | --- |
| GET | `/api/v1/vehicles` | JWT |
| POST | `/api/v1/vehicles` | JWT |
| GET | `/api/v1/vehicles/{id}` | JWT |
| PATCH | `/api/v1/vehicles/{id}` | JWT |
| DELETE | `/api/v1/vehicles/{id}` | JWT |
| PATCH | `/api/v1/vehicles/{id}/default` | JWT |

### `wallet` (3 routes)

| Method | Route | Access |
| --- | --- | --- |
| GET | `/api/v1/wallet` | JWT |
| GET | `/api/v1/wallet/transactions` | JWT |
| GET | `/api/v1/wallet/transactions/{id}` | JWT |

## Changed-file inventory in PR #6 (including this report)

- `.dockerignore`
- `.env.example`
- `.github/workflows/ci.yml`
- `Dockerfile.ocpp`
- `docs/CHARGING-CONTRACT.md`
- `docs/FIRST-LAUNCH-ISSUE-7.md`
- `docs/FIRST-LAUNCH-REVIEW-EVIDENCE.md`
- `docs/OCPP-PILOT-DEPLOYMENT.md`
- `docs/OCPP-REFERENCE-COVERAGE.md`
- `docs/OCPP-TRANSACTION-IMPLEMENTATION.md`
- `docs/PRODUCTION-ACCEPTANCE.md`
- `docs/SECURITY-TEST-MATRIX.md`
- `prisma/migrations/20261123001000_ocpp16_transaction_sequence/migration.sql`
- `prisma/migrations/20261123002000_invoice_draft_rls/migration.sql`
- `prisma/migrations/20261123003000_ocpp_connection_leases/migration.sql`
- `prisma/migrations/20261123004000_ocpp201_transaction_sequences/migration.sql`
- `prisma/migrations/20261123005000_reservation_station_policy_override/migration.sql`
- `prisma/migrations/20261123006000_reservation_credit_note_rls/migration.sql`
- `prisma/migrations/20261123007000_reservation_relevant_time_index/migration.sql`
- `prisma/migrations/20261128001000_credit_note_cumulative_cap/migration.sql`
- `prisma/migrations/20261128003000_admin_configuration_child_rls/migration.sql`
- `prisma/models/organizations.prisma`
- `prisma/models/reservations.prisma`
- `prisma/models/stations.prisma`
- `scripts/verify-charging-evidence.ts`
- `scripts/verify-customer-http.ts`
- `scripts/verify-ocpp-leases.ts`
- `scripts/verify-ocpp-websocket.ts`
- `scripts/verify-reservations.ts`
- `src/modules/admin/admin-actions.service.ts`
- `src/modules/admin/admin-config.dto.ts`
- `src/modules/admin/admin-configuration.service.ts`
- `src/modules/admin/admin-read.service.ts`
- `src/modules/admin/admin.controller.ts`
- `src/modules/admin/admin.dto.ts`
- `src/modules/admin/admin.module.ts`
- `src/modules/charging/charging-billing.ts`
- `src/modules/charging/charging-draft-invoice.service.ts`
- `src/modules/charging/charging-evidence.store.ts`
- `src/modules/charging/charging-invoice-accrual.service.ts`
- `src/modules/charging/charging-reconciliation.service.ts`
- `src/modules/charging/charging-tariff-snapshot.service.ts`
- `src/modules/charging/charging.controller.ts`
- `src/modules/charging/charging.dto.ts`
- `src/modules/charging/charging.module.ts`
- `src/modules/charging/charging.service.ts`
- `src/modules/charging/contract.ts`
- `src/modules/invoices/invoice-pdf.ts`
- `src/modules/invoices/invoices.controller.ts`
- `src/modules/invoices/invoices.service.ts`
- `src/modules/ocpp/ocpp-audit.ts`
- `src/modules/ocpp/ocpp-command-outbox.service.ts`
- `src/modules/ocpp/ocpp-command-router.ts`
- `src/modules/ocpp/ocpp-command-worker.service.ts`
- `src/modules/ocpp/ocpp-connection-lease.service.ts`
- `src/modules/ocpp/ocpp-customer-start.service.ts`
- `src/modules/ocpp/ocpp-customer-stop.controller.ts`
- `src/modules/ocpp/ocpp-customer-stop.service.ts`
- `src/modules/ocpp/ocpp-device.repository.ts`
- `src/modules/ocpp/ocpp-gateway.service.ts`
- `src/modules/ocpp/ocpp-lifecycle.service.ts`
- `src/modules/ocpp/ocpp-operations.service.ts`
- `src/modules/ocpp/ocpp-transaction.repository.ts`
- `src/modules/ocpp/ocpp.module.ts`
- `src/modules/ocpp/ocpp201-sequence.service.ts`
- `src/modules/ocpp/transaction-evidence.ts`
- `src/modules/reservations/reservations.controller.ts`
- `src/modules/reservations/reservations.dto.ts`
- `src/modules/reservations/reservations.module.ts`
- `src/modules/reservations/reservations.service.ts`
- `src/modules/wallet/wallet.controller.ts`
- `src/modules/wallet/wallet.dto.ts`
- `src/modules/wallet/wallet.service.ts`
- `tests/charging-billing.test.ts`
- `tests/ocpp-command-capacity.test.ts`
- `tests/ocpp-transaction-evidence.test.ts`

**CI review required:** only the exact latest PR head may be marked ready. Owner manually merges after reviewing all SQL, code, tests and hardware acceptance.
- Enabled charging HTTP integration now tests an authenticated owner start and stop, cross-user denial, invalid input, idempotent retries, command persistence, and the separation of command acceptance from physical charging evidence on a disposable database. The charger evidence is synthetic only inside the test suite.
