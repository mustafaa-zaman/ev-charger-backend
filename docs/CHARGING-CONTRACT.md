# Charging contract and session lifecycle

This is the **current first-launch implementation contract** (2026-11-23).
The original state machine, ownership/RLS, reservation linkage, charging evidence,
wallet and invoice rules below remain authoritative. It is not a claim of
full OCPP command coverage or hardware field certification.

## API behavior and deployment gates

- Authenticated `POST /api/v1/charging/qr/resolve` returns customer-specific
  station, EVSE/connector, confirmed reservation link (when applicable),
  `canStart` and a reason code based on station visibility, effective
  reservation policy, physical readiness and session ownership.
- `GET /api/v1/stations/:id/tariffs?connectorId=<uuid>` returns the currently
  effective configured price for that connector using the same resolver as
  charging authorization and snapshot capture. The unfiltered endpoint lists
  applicable configurations. Prices can change before authorization; the
  captured session snapshot fixes the price used for its invoice.
- If reservations are mandatory but the inherited policy lacks required slot,
  duration, advance-window or no-show configuration, QR eligibility and
  customer charging start fail with `RESERVATION_POLICY_INCOMPLETE`. No charging
  session or charger command is created.
- Customer start is orchestrated by the authenticated OCPP start controller
  and outbox, not the older placeholder `ChargingService.start()` method.
  Customer stop is handled by the separate OCPP stop controller. Both retain
  the durable `OCPP_COMMAND_WORKER_ENABLED` deployment gate and effective
  organization billing policy. When unavailable, the request fails safely.
- Read APIs provide owned charging sessions, persisted meter evidence and
  lifecycle history; authenticated SSE emits stored state changes.
- OCPP 1.6J: validated StartTransaction, MeterValues, StopTransaction;
  outbound RemoteStartTransaction and RemoteStopTransaction.
  OCPP 2.0.1: TransactionEvent Started/Updated/Ended, standalone MeterValues,
  outbound RequestStartTransaction and RequestStopTransaction.
  The actual protocol is selected at the approved charger's authenticated WSS
  handshake, not inferred from untrusted customer input.
- Hardware acceptance is still required: a charger command ACK never proves
  transaction start, kWh or physical completion. Timeout/UNKNOWN command
  outcome requires durable device/session reconciliation, never blind re-send.
- The gateway asks a connected charger for its OCPP 1.6 `ConnectionTimeOut`
  or OCPP 2.0.1 `TxCtrlr/EVConnectionTimeout`. An accepted remote start exposes
  `pendingStartDeadline` only when that value was verified on the current
  connection. The deadline is informational; elapsed time alone cannot free
  an EVSE. Automatic closure also needs an OCPP Available report received by
  the CSMS after that deadline on the same uninterrupted connection, matching
  the connector's latest status, and no transaction-start evidence. Charger
  timestamps order status frames but cannot advance the CSMS deadline.
  On December 10, 2026, STOSHI-TEST's first command was dispatched at
  07:14:36 UTC and accepted at 07:14:39 UTC; PREPARING arrived at 07:19:17 UTC
  and manual cancellation occurred at 07:29:06 UTC. Those times do not prove
  the firmware timeout or a subsequent no-transaction AVAILABLE frame. The
  actual firmware timeout remains unverified.
- A customer may call `POST /api/v1/charging/sessions/:id/cancel-pending-start`.
  Proven unsent or charger-rejected starts cancel immediately. Uncertain sent
  starts return `CANCELLATION_PENDING` and retain the EVSE until physical
  outcome is established. Once charging starts, use the existing Remote Stop.
- A Super Admin may call `POST /api/v1/admin/charging/sessions/:id/reconcile-pending-start`
  with a nonsecret charger-side evidence reference and `observedAt`. The API
  requires a current connected charger, later Available status and no recorded
  physical start, and writes an audit entry. It can append a resolution for a
  historically cancelled or failed session's unresolved reconciliation alert
  without deleting the alert; the terminal FAILED status is preserved.
  Operators must inspect the actual charger before asserting no active
  transaction.
- Charger ownership/lease fencing, encrypted token payloads and physical
  session evidence persist across service restarts. Real TLS/WSS hosting and
  charger make/firmware interoperability require independent field testing.

## Command versus physical evidence

- Authorization checks user, resource, reservation, tariff, capability and funding eligibility. Start uses one request idempotency key. The charging service commits authorization, tariff snapshot, `START_REQUESTED` session, command and outbox record together before dispatch. The state-machine's `PENDING` stage remains the logical pre-dispatch authorization gate, not a requirement to insert an intermediate row when those operations are atomic.
- Start and stop idempotency keys have separate action scopes. Store a scoped key in `charger_commands` so the existing `(charging_device_id, idempotency_key)` uniqueness cannot confuse a start retry with a stop retry. A repeated key with a different session, port or transaction ID is rejected.
- `start()` and `stop()` return `ACCEPTED`, `REJECTED` or `UNSUPPORTED` for the command. `ACCEPTED` means the charger accepted the request; it does not prove energy flow or transaction completion.
- A matching `TRANSACTION_STARTED` event moves `START_REQUESTED` to `CHARGING`. `METER_READING` updates metering evidence while the session stays active. A matching `TRANSACTION_ENDED` event moves `CHARGING` or `STOP_REQUESTED` to `COMPLETED`.
- A linked reservation stays `CONFIRMED` while remote start is unresolved. Cancellation and another start are fenced under the reservation/EVSE locks. Authenticated `TRANSACTION_STARTED` evidence moves the reservation to `ACTIVE` in the same transaction as the charging session. An explicit rejection or proven never-sent command fails only that attempt; a new idempotency key may retry while the booking and its credential remain valid. The failed attempt's authorization expires, but its shared reservation token remains active until the booking completes or policy expiry revokes it. `UNKNOWN` post-send outcomes remain unresolved and are never blindly retried.
- Reconciliation queries exclude already handled command history. Meter and invoice recovery use bounded batches; unresolvable candidates receive durable defer events and a short retry backoff, allowing other records through after restarts. New meter evidence makes a deferred meter session immediately eligible again.
- OCPP 1.6J StartTransaction retransmission resolves the exact persisted physical transaction, even after the original token is revoked. 2.0.1 late `TransactionEvent` frames are retained by transaction ID and sequence number; an older valid meter sample cannot move the session backward. A replay repairs a missing sequence marker after a crash between the physical and sequence writes.
- 2.0.1 billing boundaries require the explicit cumulative `Transaction.Begin` and `Transaction.End` contexts and retain their actual meter timestamps. Unit multipliers use decimal arithmetic. Fractional Wh beyond the ledger's exact kWh precision leaves the completed session unbilled for reconciliation. 1.6J connector-zero or transactionless telemetry is preserved without assigning it to a customer invoice.
- A matched 1.6J `MeterValues` frame received after fully finalized physical billing is retained as sanitized `POST_STOP_TELEMETRY` in `charger_events`; it does not revise the finalized meter boundary, energy, invoice or wallet liability. An unknown transaction ID still fails closed with a rejection diagnostic.
- Verified `Power.Active.Import`, `Voltage`, and `Current.Import` readings from OCPP 1.6J and 2.0.1 are retained in the existing `meter_values` storage with canonical W/V/A units and exposed in live SSE snapshots as `powerKw`, `voltageV`, and `currentA`. Unrecognized units, malformed values and future timestamps are discarded as optional telemetry without blocking valid cumulative energy evidence. Ambiguous energy registers remain rejected.
- A delayed authenticated physical start after a charger-side timeout or operator cancellation is quarantined as a durable `LateStartIncident`; it never reopens a terminal session or grants fresh charging permission with a revoked token. The incident and reconciliation alert identify the original session and EVSE, fencing sibling connectors until charger-side no-transaction evidence is audited. Raw charging tokens are redacted from that incident.
- Outbound OCPP CALLs are serialized per connected charger, with bounded queues and a distinct never-sent result if a queued command expires. Other chargers can progress independently. A sent command whose result is lost remains UNKNOWN and cannot be resent automatically.
- Timeouts, disconnects and unconfirmed physical faults keep the active state and require reconciliation. A confirmed physical failure can move it to `FAILED`. Payment failure does not change a physically completed session.
- Every normalized event carries device/EVSE/connector identity, session ID, event key, occurrence time and protocol transaction ID where applicable. The charging service must authenticate the device, correlate these IDs, deduplicate events, validate meter units/monotonicity, and write session state plus evidence atomically under a row lock.
- Pause/resume is capability gated. Neither current simulator capabilities nor an unverified physical charger advertises it. No customer control should be exposed before adapter and hardware support are verified.

| Current state | Input | Next state |
| --- | --- | --- |
| PENDING | start requested | START_REQUESTED |
| START_REQUESTED | command ACK | START_REQUESTED |
| START_REQUESTED | transaction started | CHARGING |
| CHARGING | stop requested | STOP_REQUESTED |
| STOP_REQUESTED | command ACK | STOP_REQUESTED |
| CHARGING or STOP_REQUESTED | transaction ended | COMPLETED |
| Active state | timeout/unconfirmed fault | unchanged; reconcile |

The simulator has explicit `begin`, `meter`, `finish`, `fault` and online/offline controls. A start or stop acknowledgement does not emit physical proof. Simulator evidence **now uses the same persisted ChargingEvidenceStore path** as normalized OCPP evidence, with disposable Postgres and authenticated WebSocket tests. Test mode must never call a real payment gateway or live electrical hardware.

OCA's [OCPP 1.6/2.0.1 message mapping](https://openchargealliance.org/wp-content/uploads/2024/01/ocpp_and_filling_stations-v1_0.pdf) maps 1.6 `RemoteStartTransaction`, `StartTransaction`, `MeterValues`, `StopTransaction` to the corresponding 2.0.1 request and `TransactionEvent` flow. Adapters translate these wire messages into this contract; protocol message names never enter the customer API.

## Current implementation — deferred billing (2026-11-23)

Preserve the original charging, wallet, payment, tariff, and invoice domain models.
Charging is **not free** and card authorization is **not fabricated**.

1. Authenticated customer requests charging on a commissioned, eligible connector.
   An already-registered OCPP 1.6J or 2.0.1 charger is selected based on
   authenticated WebSocket subprotocol and its approved registry version.
2. In one DB transaction, persist owner-verified authorization/token,
   START_REQUESTED session, **immutable assigned tariff snapshot**, encrypted
   OCPP remote-start command and durable outbox event. If the configured
   tariff is absent, use the organization override or applicable country/currency
   platform default. If no valid price exists, reject the start. The tax fraction is temporarily 0, with the calculator
   and TaxRule schema intact for subsequent admin configuration.
3. Hardware confirmations alone are not physical energy. Only validated
   transaction start/meter/stop evidence changes session lifecycle and kWh.
4. Once the physical session is COMPLETED, an invoice accrual event is created.
   The background worker idempotently prepares and issues a 0%-tax invoice
   based on its immutable tariff and measured usage. A crashed worker can
   retry missing or draft invoices; no duplicate bill must be issued.
5. Wallet API exposes unpaid invoice **outstandingBills** alongside the
   existing spendable balance. Unpaid charging debt is not a wallet top-up,
   wallet debit or fake captured provider payment. The existing payment,
   InvoiceSettlement, refund and ledger architecture remains unchanged
   for later card integration and actual settlement.

`OCPP_COMMAND_WORKER_ENABLED` is a deployment safeguard; disabling it
does not remove the payment domain. OCPP persistent WSS, trusted device
commissioning and safe command worker ownership are still mandatory.

Reference implementations are **architectural guidance**, not copied source:
[mikuso/ocpp-rpc](https://github.com/mikuso/ocpp-rpc) for OCPP-J
request/response correlation, JSON validation and connection lifecycle;
[opencpo/opencpo-core](https://github.com/opencpo/opencpo-core) for
version-specific handlers and charger profiles. See the reference coverage
audit before claiming full OCPP command coverage.

## Reservations, provisional future availability and deferred invoices

Future booking eligibility is based on the **requested reservation interval**,
not only the charger's present physical status. A running charger with an
unknown physical end may have a distant future time shown as
`provisional: true`, `physicalEndUnverified: true` and
`reasonCode: ACTIVE_SESSION_END_UNKNOWN`. This is **not a guaranteed
reservation**. Immediate physically busy slots and all overlapping
PENDING/CONFIRMED/ACTIVE reservation intervals remain blocked. Booking
stays PENDING until the charger later accepts ReserveNow near arrival.
Cancellation fee uses the first persisted customer request time, never
the eventual delayed charger response.

After OCPP physical completion, a separate charging invoice uses trusted meter
registers and an immutable tariff, temporarily 0% tax. Paid reservations get
their own `invoices.reservation_id` invoice upon charger confirmation, while
free reservations never create a positive reservation fee invoice.
`charging_sessions.reservation_id` keeps the relationship visible.
Customer invoice list/detail exposes `invoiceType`, `reservationId`
and `chargingSessionId`. Outstanding invoice debt is separate from spendable
wallet principal. Card-provider capture remains deferred; existing payment,
credit-note and settlement architecture is not bypassed or removed.
