# First-launch implementation — Issue #7

**Working location:** Existing [draft PR #6](https://github.com/mustafaa-zaman/ev-charger-backend/pull/6).
No new PR was opened, no merge/deployment was performed, and no production
migrations were executed. Operators must manually review and migrate staging.

## Architecture preserved

This implementation extends the **existing** `reservation_policies` table;
no new reservations, reservation billing, wallet, payment, invoice, or
notifications business tables have been created. In particular, the existing
`reservations`, `reservation_events`, `charging_sessions`, `invoices`,
`invoice_items`, `credit_notes`, `invoice_settlements`, `wallets`,
`wallet_transactions` and `outbox_events` remain authoritative.

Existing `invoices.reservation_id` and
`charging_sessions.reservation_id` are used. Other existing
`reservation_id` foreign keys in payment intents/wallet transactions are
left available for later settlement provider integration.

The migration
`20261123005000_reservation_station_policy_override/migration.sql`
only adds station overrides, slots and cancellation/no-show fee fields
to the existing `reservation_policies`. A NULL station_id keeps the
organization default. The migration replaces the original single
organization-wide unique constraint with two partial unique indexes:
one default per organization and one override per station. Existing rows
remain defaults. The original organization policy is not overwritten by
station configuration.

A second migration `20261123006000_reservation_credit_note_rls/migration.sql`
only adds tightly scoped platform RLS policies for reading and inserting
existing reservation-linked `credit_notes`. It creates no business table
and permits approved cancellation/no-show financial adjustments while
remaining inaccessible to ordinary customers.


## Booking lifecycle

Customer slots are based on station-local IANA timezone, operating hours,
closures, charging occupancy, pending/confirmed reservations, free EVSEs,
commissioned connected devices and verified OCPP capabilities.

Booking writes a `PENDING` reservation, immutable policy snapshot,
short-lived hashed APP idTag, encrypted OCPP `ReserveNow` command and
outbox notification atomically. Booking start time is not a field in
either supported OCPP `ReserveNow` version; remote reservation command
dispatch is therefore delayed until just before arrival. The EVSE is
logically occupied in backend during PENDING but the physical charger
is not blocked unnecessarily early.

Only an explicit charger `Accepted` response makes a reservation
`CONFIRMED`. A rejected/unknown/time-out outcome is not falsely confirmed.
A paid booking fee is added exactly once to existing `invoices` and
`invoice_items` after confirmation using the effective organization or platform
tax setting. Configure the launch setting to 0% where applicable. Free reservation fees
are 0 with no positive invoice. Existing wallet `outstandingBills`
calculates unpaid invoices less legitimate settlement/credit-note effects;
spendable wallet principal is unchanged.

Customer cancellation of PENDING that was never sent releases its token.
Once physically confirmed, `CancelReservation` acceptance controls
cancellation status. Rejected cancellation is retryable via a new
idempotent command; unknown outcomes require reconciliation.
Policy-snapshotted cancellation/no-show adjustments use **credit notes**,
never invented card refunds, payment captures, wallet credits or debits.
Expiry and no-show sweep is idempotent; unused reservation tokens are revoked.

A confirmed reservation owner can start charging only on its reserved
EVSE/connector. The same token accepted by the charger is reused and
`charging_sessions.reservation_id` records the relationship.
Direct charging remains available for non-reserved connectors where
the station's permitted policy permits it. Physical transaction end
marks the linked booking COMPLETED, and verified charging metering
causes a **separate charging invoice**.

## Super Admin operations

Existing role guard, platform verification, audit and outbox are used
for new organization onboarding/verification/settings, station
create/update/status/hours/closures, secure charger credential
provisioning/commissioning, EVSE/connector registration,
capability attestation, QR issuance/revocation, energy tariff
create/assignment, secure atomic QR rotation, and per-station FREE/PAID reservation policy
configuration. An active station must be explicitly approved;
provisioning a charger never enables high-voltage charging by itself.

The QR resolve response computes actual hardware availability and
reservation conflict rather than returning a constant false.

## Notifications limitation requiring approval

Existing `outbox_events` can reliably **emit** reservation status,
booking confirmation, billing and cancellation events for downstream
email/push/integration processing.

**A basic in-app notice feed now exists without a new table**:
`GET /api/v1/reservations/notifications` reads owner-scoped confirmation,
reminder, cancellation, expiry and no-show notices from existing
`reservation_events`. `GET /api/v1/reservations/:id/events` exposes
owner-only status history. The worker records an idempotent pre-arrival
reminder event and matching outbox event, never an invented email/push
delivery confirmation.

**Unread/read state, provider delivery receipts, message retention policy
and acknowledged delivery** do not exist in the current business schema.
These cannot be represented reliably by the immutable reservation history
alone. In compliance with Issue #7 no notification table was introduced.
Additional durable inbox/receipt tracking requires separate approval.

## Release gates

- Automated validation: TypeScript, lint, schema, migrations, full
  customer/admin security route inventory, OCPP WebSocket, device
  registration, reservation/charging/invoice database integration,
  RLS, idempotency, negative race tests. Check the latest CI
  run and do **not** treat this document as a substitute for actual results.
- Persistent TLS/WSS staging with a verified charger and 1.6J/2.0.1
  commands must pass physical/electrical commissioning.
- The actual card capture provider, CPO portal, and OCPI roaming are
  explicitly outside first launch.
- Do not merge PR #6 or deploy/migrate production automatically.
