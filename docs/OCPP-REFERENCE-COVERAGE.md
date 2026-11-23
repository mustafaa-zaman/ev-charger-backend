# OCPP reference implementation comparison (2026-11-23)

This is a **feature audit, not a claim of a verbatim clone**.
Reference code is not copied into this NestJS/PostgreSQL service.

## Protocol negotiation and version isolation

The authenticated WSS upgrade reads the offered `Sec-WebSocket-Protocol`
(`ocpp1.6` or `ocpp2.0.1`) and matches it with the registered,
commissioned charger's `protocol_version`. Mismatches fail the handshake.
Once connected, each charger uses the correct schema set and a distinct
version-specific handler/remote command payload. This is **automatic selection
for an already registered/supported version**, not a safe way to dynamically
change the charger's approved version from untrusted input alone.

## References

- [mikuso/ocpp-rpc](https://github.com/mikuso/ocpp-rpc):
  RPC-over-WebSocket session management, CALL/CALLRESULT/CALLERROR
  correlation, timeout handling, strict schema validation, lifecycle,
  authentication, reconnection behavior. It is a **protocol transport
  library**, not a source of truth for wallet billing and sessions.
- [opencpo/opencpo-core](https://github.com/opencpo/opencpo-core):
  distinct `ocpp16/` and `ocpp201/` protocol/handler modules,
  vendor-profile compatibility and charger management; it additionally
  advertises PKI, Redis event bus, OCPI and smart charging that are
  **not all present** in this application.

## Current coverage (verified by implementation review, not hardware)

| Capability | 1.6J | 2.0.1 |
| --- | --- | --- |
| Authenticated WebSocket, Boot, Heartbeat | Implemented | Implemented |
| StatusNotification | Implemented | Implemented |
| Authorize | Implemented | Implemented |
| Physical charging start / stop | StartTransaction / StopTransaction | TransactionEvent Started / Ended |
| Metering | MeterValues | TransactionEvent (meter samples) |
| Customer remote start / stop | RemoteStartTransaction / RemoteStopTransaction | RequestStartTransaction / RequestStopTransaction |
| Durable commands, response correlation, schema validation | Implemented | Implemented |
| Per-charger PostgreSQL ownership, fencing, reconciliation | Implemented | Implemented |
| Firmware update, diagnostics, unlock, reset, reservations, configuration commands | Not fully implemented | Not fully implemented |
| Smart charging / scheduling / variable monitoring / certificate management | Not fully implemented | Not fully implemented |
| Vendor/firmware charger profiles and PKI | Not equivalent to reference | Not equivalent to reference |
| Hardware interoperability/certification | Not field-tested | Not field-tested |

The local `ocpp/schemas/v16` and `ocpp/schemas/v201` directories
validate numerous additional OCPP request/response shapes. **Schema
availability does not imply implemented application command handling.**
Unsupported charger-originated actions produce OCPP errors, rather than
fake success acknowledgements. No assertion of 100% protocol coverage or
a same-to-same copy of either reference is justified.

## Deferred billing, not payment removal

The existing wallet balances, payment intents, payment methods, captured
payment/refund tables, invoice settlements, tax rules and financial ledger
remain. Completed usage is invoiced at an assigned tariff (or temporary
10-per-kWh fallback), 0% tax, and shown as an unpaid amount due on the
wallet endpoint. Spendable wallet principal is not silently modified.
The card provider is the only deferred integration; existing accounting
tables and financial guards are preserved.
