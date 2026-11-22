# EV charging backend — current implementation and production gates

## Verified foundation
- Authenticated OCPP 1.6J and 2.0.1 WebSocket transports, schema validation and outbound CALL correlation.
- Inbound 1.6 Authorize, StartTransaction, MeterValues and StopTransaction, plus
  2.0.1 Authorize and TransactionEvent Started/Updated/Ended.
- Transaction identifiers and physical evidence are correlated to a **pre-existing authorized,
  user-owned charging session**, registered token and a unique physical port.
  Unmatched or orphan events must never create a paid session.
- Cumulative energy readings are stored as whole Wh with monotonicity, replay,
  physical-connector mapping and row/transaction locking.
- Internal simulator evidence persists physical start/meter/end transitions and
  stays independent of payment collection.
- Optional encrypted command outbox creates charger commands and outbox events
  after explicit ownership, authorization, charger capability and heartbeat checks.
  Unknown network outcomes are reconciled, not blindly retried.
- Decimal-safe energy/time/flat quote calculator and idempotent **DRAFT only**
  invoice preparation from physically completed sessions and immutable tariff snapshots.
- Disposable database/WebSocket regression tests run through CI.

## Intentionally not enabled / not production ready
- Customer start/stop HTTP routes remain 503: create the authorization,
  eligible funding hold, immutable tariff snapshot, session, command and outbox
  in one validated transaction **before enabling any customer command**.
- The internal outbox requires `OCPP_COMMAND_KEY_BASE64` (32 random bytes,
  base64) and a dedicated worker. It must be used only by trusted internal code;
  no public send-command endpoint exists. Crash recovery requires reconciliation.
- Payment authorization, capture, refunds, wallet settlement and legal invoice
  issuance are not implemented; a draft is not a bill sent to a customer.
- Real charger compatibility, prolonged WSS interoperability, multi-instance
  connection ownership/fencing, worker leadership, reconnect and unknown physical
  outcome reconciliation require deployment/hardware verification.
- A successful Vercel deployment proves only the HTTP build, **not** persistent WSS.
  Production OCPP service needs a long-running TLS-enabled host and an explicit
  hardware acceptance matrix.

Do not remove the 503 gates or merge a draft PR as feature-complete without
funding, capability, hardware, reconciliation and operational acceptance tests.


## Phase 3–6 implementation added after initial review

- `OcppCommandOutbox.enqueue` now requires an unexpired **CHARGING** payment intent and a matching provider payment authorization amount for REMOTE_START. It verifies the same payment hold and registered token again at dispatch time. A token alone is not sufficient funding.
- `OcppCommandWorker` is **opt-in**, polls a bounded batch of locally booted charger connections, fences expired or previously dispatched commands as `UNKNOWN`, and never retries an unknown physical outcome.
- Worker startup fails closed without `OCPP_COMMAND_KEY_BASE64` and both `OCPP_SINGLE_INSTANCE_GATEWAY_ACK=true` and `OCPP_PERSISTENT_RUNTIME_ACK=true`. Production direct WSS TLS files are required. These flags are operator attestations, not proof of production readiness.
- `ChargingReconciliationService` raises one durable operator outbox event for stalled start/stop and disconnected charging sessions, without changing the physical state.
- `POST /api/v1/charging/sessions/:id/stop` now has an opt-in implementation. It verifies session ownership, a physical transaction, charger readiness/capability, and atomically persists `STOP_REQUESTED`, a charger command, and an outbox event. It returns 503 unless **both** `OCPP_CUSTOMER_STOP_ENABLED` and `OCPP_COMMAND_WORKER_ENABLED` are true. An ACK is not transaction completion.
- Database integration tests exercise payment-hold rejection, remote-command idempotency, orphan/expired commands, physical-stop state transitions, and reconciliation idempotency.

### Still outstanding (do not represent as fully completed)
- Customer start still returns 503. End-to-end provider authorization, tariff assignment/snapshot, session creation, and command creation must be committed with strong funding guarantees.
- No live provider capture, wallet settlement, legal tax invoice issuance, credit/reversal/refund workflow, or verified integration with an actual merchant account.
- Real charging-station hardware, production multi-instance WSS leadership/lease fencing, operational runbooks, and interoperability testing remain external acceptance requirements. A green CI pipeline tests synthetic chargers, not real hardware.
