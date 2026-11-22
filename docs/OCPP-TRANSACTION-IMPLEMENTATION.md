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
