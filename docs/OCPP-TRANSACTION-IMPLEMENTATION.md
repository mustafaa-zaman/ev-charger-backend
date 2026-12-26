# EV charging backend — implementation and production gates

## Existing architecture preserved

NestJS modular monolith, Prisma/PostgreSQL, authenticated charging sessions,
wallet ledger, payment intents/methods, invoices, settlements and tax rules
remain in place. **Card-provider payment capture is the later integration,
not a reason to delete payment or billing logic.**

The customer deferred-charging path requires the durable
`OCPP_COMMAND_WORKER_ENABLED` gate and effective organization billing policy. The customer-owned session authorization,
ephemeral charger token, immutable tariff snapshot, encrypted command, and
outbox event are committed atomically. Assigned tariff is used where possible;
organization or applicable country/currency platform rate is used after resource tariffs; absent pricing fails closed. The effective organization/platform tax rate and inclusive setting are captured with the session price.
Tax calculation and TaxRule data model remain for future admin configuration.

On verified physical start/meter/end, energy and elapsed time are persisted.
Only physical completion triggers invoice accrual. A durable outbox event
records the need to bill; an idempotent worker creates/finishes any missing
invoice and retries safely after restart. Invoice `ISSUED` amount is exposed
as `outstandingBills` in `GET /api/v1/wallet`. This customer debt is
separate from spendable `wallet.balance_cached`; **no fake wallet credit,
wallet debit or captured card payment** is created. Future card capture pays
these existing invoices through the retained settlement workflow.

## OCPP protocols and supported actions

Authenticated WebSocket negotiation selects `ocpp1.6` versus
`ocpp2.0.1` only when it matches the registered/approved charger's version.
Each uses the correct JSON schemas and version-specific payload adaptation.

- OCPP 1.6J: BootNotification, Heartbeat, StatusNotification, Authorize,
  StartTransaction, MeterValues, StopTransaction, outbound
  RemoteStartTransaction and RemoteStopTransaction.
- OCPP 2.0.1: BootNotification, Heartbeat, StatusNotification, Authorize,
  TransactionEvent Started/Updated/Ended and outbound RequestStartTransaction
  and RequestStopTransaction.
- Request/response message correlation, CALLERROR, timeouts, command
  idempotency, strict payload schemas and physical transaction evidence
  are implemented. Command ACK never proves physical charging.
- PostgreSQL charger leases, renewable fencing epochs, per-owner command
  routing, unknown-outcome reconciliation and safe recovery of provably
  never-sent starts are implemented and covered by synthetic DB/WS tests.

**Not** a line-for-line clone of mikuso/ocpp-rpc or opencpo/opencpo-core;
the former is an RPC transport reference and the latter additionally
implements many protocol modules. Full firmware/diagnostic/smart-charge/
certificate/charger-profile commands are **not** A-to-Z implemented yet.
See [OCPP-REFERENCE-COVERAGE.md](OCPP-REFERENCE-COVERAGE.md) for audit.

## Production/field gates

Automated CI runs schema, TypeScript, security, live WebSocket, simulator,
charging lifecycle, database, fencing and billing idempotency checks.
It cannot prove physical charger interoperability, electrical safeguards,
operational TLS/WSS hosting, merchant capture, or human on-call response.
The PR remains draft until operators approve hardware staging and release.
Vercel HTTP deployments must not be used as evidence of persistent WSS.
