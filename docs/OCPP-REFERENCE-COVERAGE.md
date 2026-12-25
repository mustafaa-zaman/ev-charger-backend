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
10-per-kWh fallback), with configured tax and an immutable invoice snapshot.
The wallet endpoint shows the unpaid amount due. Spendable wallet principal
is not silently modified.
The card provider is the only deferred integration; existing accounting
tables and financial guards are preserved.

## Final audit of PR #6 transaction handling

The following audit addresses findings against `9b9bb6b`. The corrections are
in `7657794f8fcaf5e6616b48beb2be2ff548ab8464` except findings 1 and 2,
whose earlier PR commits were retested with this head. A **PASS** below means
the named automated test passed against disposable PostgreSQL/PostGIS; it does
not establish field interoperability. Source links point to this repository.
The [OCA protocol specifications](https://openchargealliance.org/protocols/open-charge-point-protocol/)
are normative; Mobility House, CitrineOS and SteVe are comparison references.

| # / priority | Root cause and corrected source | Protocol reference | Regression evidence and result | Commit | Remaining limit |
| --- | --- | --- | --- | --- | --- |
| 1 / P1 | Booking was activated on command request. [Physical evidence store](../src/modules/charging/charging-evidence.store.ts#L65) now moves `CONFIRMED` to `ACTIVE` with verified start; failure keeps safe retry eligibility. | [SteVe reservation handling](https://github.com/steve-community/steve/blob/master/src/main/java/de/rwth/idsg/steve/repository/impl/ReservationRepositoryImpl.java) | [Reservation integration](../scripts/verify-reservations.ts): success, rejection/retry, never-sent, expiry, cancellation race, delayed UNKNOWN; **PASS**. | `ddd8677, 2a5fcad` | Real charger confirmation remains untested. |
| 2 / P1 | Old unresolved rows monopolized worker batches. [Reconciliation](../src/modules/charging/charging-reconciliation.service.ts#L19), [outbox](../src/modules/ocpp/ocpp-command-outbox.service.ts#L239), invoice and reservation recovery use eligibility and durable defer records. | Internal worker audit; no external implementation is claimed starvation-free. | [Charging integration](../scripts/verify-charging-evidence.ts): 41 rejected, 41 missing meters, 41 unbillable invoices, concurrent workers; [reservation integration](../scripts/verify-reservations.ts); **PASS**. | `ddd8677` | Operational backlog alerting remains required. |
| 3 / P1 | 1.6 replay selected a recent connector session and rechecked mutable token. [Lifecycle](../src/modules/ocpp/ocpp-lifecycle.service.ts#L144) resolves exact original event/session and fingerprint. | [SteVe transaction service](https://github.com/steve-community/steve/blob/master/src/main/java/de/rwth/idsg/steve/service/CentralSystemService16_Service.java), [Mobility House correlation](https://github.com/mobilityhouse/ocpp/blob/master/ocpp/charge_point.py) | [WebSocket integration](../scripts/verify-ocpp-websocket.ts): same/different message ID, revoked token, conflict and historical session; **PASS**. | `7657794` | Process restart is covered by persistent evidence and reconnect test, not physical hardware. |
| 4 / P1 | UNKNOWN remote start was excluded even if sent. [Lifecycle](../src/modules/ocpp/ocpp-lifecycle.service.ts#L65) correlates `remoteStartId`, token, device and resource, excluding proven never-sent commands. | [CitrineOS TransactionEvent](https://github.com/citrineos/citrineos-core/tree/4fd7599b91c2fb6e6065e7c9b94be69880cced27/packages/ocpp/src/handlers/requests/2) | [WebSocket integration](../scripts/verify-ocpp-websocket.ts): UNKNOWN/delayed Started, wrong ID, never-sent and invalid token; **PASS**. | `7657794` | Ambiguous commands are never automatically resent. |
| 5 / P1 | Sequence high-water rejected unseen older frames and unmatched frames lacked durable staging. [Sequence](../src/modules/ocpp/ocpp201-sequence.service.ts#L16), [repository](../src/modules/ocpp/ocpp-transaction.repository.ts#L25), [gateway](../src/modules/ocpp/ocpp-gateway.service.ts#L278) preserve canonical replay and recover late evidence; replay heals a crash between lifecycle and sequence writes. | [OCA 2.0.1 offline ordering](https://openchargealliance.org/wp-content/uploads/2024/01/new_in_ocpp_201-v10.pdf), [Mobility House schema](https://github.com/mobilityhouse/ocpp/blob/master/ocpp/v201/schemas/TransactionEventRequest.json) | [WebSocket integration](../scripts/verify-ocpp-websocket.ts): 0,2,1,3, Updated/Ended before Started, reordered JSON, conflict, restart worker and crash marker; **PASS**. | `7657794` | Gap closure and long-lived orphan events require operational review. |
| 6 / P1 | Array position was mistaken for a transaction boundary. [Normalizer](../src/modules/ocpp/transaction-evidence.ts#L25) retains context and timestamp; [evidence store](../src/modules/charging/charging-evidence.store.ts#L105) bills only verified exact boundaries. | [CitrineOS meter utilities](https://github.com/citrineos/citrineos-core/blob/4fd7599b91c2fb6e6065e7c9b94be69880cced27/packages/base/src/util/meter-value-utils.ts) | [Meter unit tests](../tests/ocpp-transaction-evidence.test.ts), [charging integration](../scripts/verify-charging-evidence.ts): mixed/unsorted samples, missing/late boundary, exact invoice; **PASS**. | `7657794` | Ambiguous or overprecision energy remains unbilled for reconciliation. |
| 7 / P1 | Premature `take: 3` hid valid tokens on multi-port chargers. [Lifecycle lookup](../src/modules/ocpp/ocpp-lifecycle.service.ts#L65) filters token hash and remote-start identity in SQL before bounded selection. | [CitrineOS authorization handler](https://github.com/citrineos/citrineos-core/tree/4fd7599b91c2fb6e6065e7c9b94be69880cced27/packages/ocpp/src/handlers/requests/2) | [WebSocket integration](../scripts/verify-ocpp-websocket.ts): eight EVSEs, later token, unknown/foreign/revoked token; **PASS**. | `7657794` | Charger-specific token interoperability needs hardware tests. |
| 8 / P2 | 1.6 transaction ID is optional and connector zero is station telemetry. [Gateway](../src/modules/ocpp/ocpp-gateway.service.ts#L259) and [repository](../src/modules/ocpp/ocpp-transaction.repository.ts#L190) preserve unattributed evidence without billing it. | [Mobility House 1.6 MeterValues schema](https://github.com/mobilityhouse/ocpp/blob/master/ocpp/v16/schemas/MeterValues.json) | [WebSocket integration](../scripts/verify-ocpp-websocket.ts): connector zero, missing/wrong transaction ID, valid and power-only values; **PASS**. | `7657794` | Station telemetry has no customer billing attribution. |
| 9 / P2 | Stop discarded optional 1.6 evidence and repeated stops could conflict. [Lifecycle stop](../src/modules/ocpp/ocpp-lifecycle.service.ts#L241) records `transactionData`, reason and `idTag`; retains `meterStop` as end register. | [CitrineOS stop handler](https://github.com/citrineos/citrineos-core/tree/4fd7599b91c2fb6e6065e7c9b94be69880cced27/packages/ocpp/src/handlers/requests/1.6) | [WebSocket integration](../scripts/verify-ocpp-websocket.ts): transactionData, same/different ID replay and conflicting meter; **PASS**. | `7657794` | Vendor-specific reason semantics need device validation. |
| 10 / P2 | Nonzero 2.0.1 unit multiplier was rejected. [Normalizer](../src/modules/ocpp/transaction-evidence.ts#L48) uses exact decimal Wh and bounded exponent/precision. | [Mobility House TransactionEvent schema](https://github.com/mobilityhouse/ocpp/blob/master/ocpp/v201/schemas/TransactionEventRequest.json) | [Meter unit tests](../tests/ocpp-transaction-evidence.test.ts), [WebSocket integration](../scripts/verify-ocpp-websocket.ts): positive/negative multiplier, fractional Wh, overflow; **PASS**. | `7657794` | Values beyond exact billing precision remain raw, unbilled. |
| 11 / P2 | Multiple outstanding CALLs per charger could reorder commands. [Router](../src/modules/ocpp/ocpp-command-router.ts#L105) serializes one in flight while keeping bounded per-device queues; [outbox](../src/modules/ocpp/ocpp-command-outbox.service.ts#L239) selects ready owners fairly. | [Mobility House CALL lock](https://github.com/mobilityhouse/ocpp/blob/master/ocpp/charge_point.py) | [Capacity unit tests](../tests/ocpp-command-capacity.test.ts): same/other charger, pre-send expiry, replacement; [WebSocket integration](../scripts/verify-ocpp-websocket.ts): CALLERROR/late response; **PASS**. | `7657794` | Multi-node physical network performance remains unmeasured. |
| 12 / P2 | TransactionEvent response ignored supplied authorization token. [Lifecycle](../src/modules/ocpp/ocpp-lifecycle.service.ts#L306) and [gateway](../src/modules/ocpp/ocpp-gateway.service.ts#L278) return schema-valid `idTokenInfo` when a token is supplied, with invalid credentials denied. | [OCA 2.0.1](https://openchargealliance.org/protocols/open-charge-point-protocol/), [CitrineOS handler](https://github.com/citrineos/citrineos-core/tree/4fd7599b91c2fb6e6065e7c9b94be69880cced27/packages/ocpp/src/handlers/requests/2) | [WebSocket integration](../scripts/verify-ocpp-websocket.ts): valid/invalid Started, Updated, no-token Ended, replay; **PASS**. | `7657794` | Authorization decisions for manufacturer-specific token types need hardware conformance tests. |

### Before and after

| Protocol | Before this audit | After this audit (automated evidence only) |
| --- | --- | --- |
| 1.6J | Historical Start replay could select the wrong connector session; optional meter/stop evidence was rejected or lost. | Exact original transaction replay, unattributed station telemetry retention, StopTransaction optional data and conflict handling. |
| 2.0.1 | UNKNOWN physical start, unseen historical sequence, array-order meter boundary and nonzero multiplier were mishandled. | Correlated UNKNOWN recovery, durable out-of-order staging/replay, context-based exact meters and token-aware TransactionEvent response. |

No OCA certification, multi-manufacturer hardware result, TLS/WSS staging result or
production acceptance follows from these automated checks.

## Final reference-based corrections on PR #6

These corrections retain the original OCPP 1.6J and 2.0.1 flows. The
[OCA specifications](https://openchargealliance.org/protocols/open-charge-point-protocol/)
remain authoritative. The [Mobility House 2.0.1 TransactionEvent schema](https://github.com/mobilityhouse/ocpp/blob/master/ocpp/v201/schemas/TransactionEventRequest.json)
and [CitrineOS metering utility](https://github.com/citrineos/citrineos-core/blob/4fd7599b91c2fb6e6065e7c9b94be69880cced27/packages/base/src/util/meter-value-utils.ts)
were engineering comparisons; neither establishes certification for this server.

| Finding | Root cause and correction | Regression evidence | Remaining limit |
| --- | --- | --- | --- |
| Fractional billing | Decimal meter registers were accepted physically but draft billing required integer registers. [Draft invoice](../src/modules/charging/charging-draft-invoice.service.ts) now subtracts exact registers; [billing quote](../src/modules/charging/charging-billing.ts) rounds the delivered decimal Wh by the approved tariff step. Registers are `decimal(20,6)`, `energy_kwh` and invoice quantity are `decimal(20,6)`, and raw meter values are `decimal(24,8)`. | [Billing unit tests](../tests/charging-billing.test.ts) and [charging DB integration](../scripts/verify-charging-evidence.ts): integer and fractional differences, issued items, wallet outstanding liability, one invoice on retry, no payment or ledger posting. | Delivered energy finer than 0.001 Wh cannot fit `energy_kwh` exactly and remains unbilled for reconciliation. |
| 2.0.1 Updated authorization | Charger-wide token lookup could accept another EVSE's customer token. [Lifecycle](../src/modules/ocpp/ocpp-lifecycle.service.ts) now resolves authenticated device, transaction and optional port before deciding `idTokenInfo`; generic Authorize remains separate. | [WebSocket integration](../scripts/verify-ocpp-websocket.ts): correct token and another active EVSE's token against the same transaction. | Charger-specific stopping-token rules need hardware interoperability checks. Physical evidence remains distinct from authorization response. |
| 2.0.1 crash replay | A crash after physical evidence but before charger audit left no replay marker. [Physical event](../src/modules/charging/charging-evidence.store.ts) stores canonical request identity, sequence and original response; [lifecycle](../src/modules/ocpp/ocpp-lifecycle.service.ts) verifies the original session/port and repairs missing audit and sequence. Pending recovery uses a protected token digest, never the redaction marker. | [WebSocket integration](../scripts/verify-ocpp-websocket.ts): delete both audit and sequence after physical start, retransmit, verify one physical event; buffered event replay and reconnect. | A full process-kill matrix at every commit boundary and real device retransmission are still required. |
| Rejected replay | Sequence replay looked up a rejected event but returned an empty CALLRESULT. [Sequence service](../src/modules/ocpp/ocpp201-sequence.service.ts) now reads the persisted CALLERROR outcome, while authorization `Invalid` remains a valid CALLRESULT. | [WebSocket integration](../scripts/verify-ocpp-websocket.ts): contradictory boundaries, repeated frame with different message ID, invalid-token response replay. | Temporary DB failures are retried rather than recorded as accepted physical evidence. |
| Boundary timestamps | Context labels alone could select a boundary outside the physical interval. [Normalizer](../src/modules/ocpp/transaction-evidence.ts) and [lifecycle](../src/modules/ocpp/ocpp-lifecycle.service.ts) enforce a documented ±5-minute event/sample skew and future-time bound; [meter recovery](../src/modules/charging/charging-reconciliation.service.ts) uses the same interval. | [Meter unit tests](../tests/ocpp-transaction-evidence.test.ts) and [WebSocket integration](../scripts/verify-ocpp-websocket.ts). | Clock skew beyond policy requires manual reconciliation; raw evidence is retained and no boundary is fabricated. |
| Worker fairness | Newest-first invoice and meter recovery could starve older eligible work. [Invoice recovery](../src/modules/charging/charging-invoice-accrual.service.ts), [meter recovery](../src/modules/charging/charging-reconciliation.service.ts) and [pending OCPP recovery](../src/modules/ocpp/ocpp-transaction.repository.ts) now use oldest eligible deterministic batches and durable cooldowns. [Operational snapshot](../src/modules/ocpp/ocpp-operations.service.ts) exposes backlog count and oldest reconciliation age. | [Charging DB integration](../scripts/verify-charging-evidence.ts): 41 unresolved records, recoverable later record, worker restart and duplicate prevention; [WebSocket integration](../scripts/verify-ocpp-websocket.ts) exercises pending recovery. | Backlog-age alert routing and sustained multi-worker load measurement remain operational gates. |

## Final meter-recovery and pending-sequence corrections

The [OCA OCPP specifications](https://openchargealliance.org/protocols/open-charge-point-protocol/)
govern protocol fields and message behavior. The [Mobility House TransactionEvent
schema](https://github.com/mobilityhouse/ocpp/blob/master/ocpp/v201/schemas/TransactionEventRequest.json)
separates event time from meter sample time. The [CitrineOS meter utility](https://github.com/citrineos/citrineos-core/blob/4fd7599b91c2fb6e6065e7c9b94be69880cced27/packages/base/src/util/meter-value-utils.ts)
and [transaction persistence](https://github.com/citrineos/citrineos-core/blob/4fd7599b91c2fb6e6065e7c9b94be69880cced27/packages/dal/src/repositories/sequelize/transaction-event.ts)
are engineering comparisons. The five-minute tolerance and pending-event policy
are this application's rules, not universal OCPP requirements.

| Finding | Root cause and corrected implementation | Regression evidence | Remaining limit |
| --- | --- | --- | --- |
| Boundary recovery | Recovery accepted `Transaction.Begin` or `Transaction.End` anywhere in a session. [Shared timestamp predicate](../src/modules/ocpp/transaction-evidence.ts) now checks measurement time against the corresponding physical start or stop for both live and historical paths; [meter recovery](../src/modules/charging/charging-reconciliation.service.ts) also rejects contradictory candidates and opening samples after closing samples. [Late evidence ingestion](../src/modules/ocpp/ocpp-transaction.repository.ts) applies the same rule. Receipt time does not replace measurement time. | [Unit test](../tests/ocpp-transaction-evidence.test.ts): each side of the five-minute window and midway readings. [Charging/PostGIS integration](../scripts/verify-charging-evidence.ts): invalid long-session boundaries, reversed timestamps, conflicting registers, late valid fractional evidence, one invoice and no wallet debit. [WebSocket integration](../scripts/verify-ocpp-websocket.ts): invalid delayed end sample retains physical completion but cannot bill. | Invalid raw evidence remains available for operator review; no reading is fabricated or an issued invoice repriced. |
| Pending sequence identity | Pending audit rows were absent from sequence conflict lookup and staging locked on message ID. [Sequence service](../src/modules/ocpp/ocpp201-sequence.service.ts) distinguishes identical pending acknowledgement from completed replay; [transaction repository](../src/modules/ocpp/ocpp-transaction.repository.ts) serializes staging by organization, authenticated device, transaction and sequence, then compares canonical payload fingerprints. | [WebSocket integration](../scripts/verify-ocpp-websocket.ts): seq 1 then 2, changed seq 1, same/different message IDs, reordered JSON, pending Ended and later Started. [PostGIS concurrency integration](../scripts/verify-ocpp-leases.ts): concurrent staging, one durable row per sequence, protected token digest and conflict rejection. | Pending acknowledgement remains distinct from completed transaction proof. Real charger retransmission behavior requires hardware interoperability testing. |

### Partial boundary chronology regression

When one register was already persisted, recovery compared the other sample
against `started_at` or `stopped_at` instead of the existing register's actual
measurement timestamp. A disposable PostGIS reproduction with a 10:04 opening
sample and 10:02 closing sample returned **5 recoveries instead of 2 valid
recoveries**. Both samples individually fit their five-minute physical-event
windows, but their order is contradictory.

[Persisted boundary lookup](../src/modules/charging/persisted-boundary.ts)
now requires the exact OCPP 2.0.1 physical start/end event, its transaction ID,
meter value and meter row linked by the event key. A periodic reading cannot
replace that link. [Recovery](../src/modules/charging/charging-reconciliation.service.ts)
compares actual opening and closing sample times; an unavailable original
timestamp remains unbilled. [Live lifecycle](../src/modules/ocpp/ocpp-lifecycle.service.ts)
uses the same verified opening timestamp before accepting a closing register.
Contradictory end evidence still records physical completion without an invoice.

[Charging/PostGIS integration](../scripts/verify-charging-evidence.ts) covers
valid and reversed partial boundaries, overlapping skew windows, missing
original timestamps, both boundaries missing, delayed fractional evidence,
idempotent invoice accrual and no invalid wallet liability. [WebSocket
integration](../scripts/verify-ocpp-websocket.ts) verifies the live rejected
closing sample and preserved physical completion. [Unit tests](../tests/ocpp-transaction-evidence.test.ts)
check independent five-minute windows and actual meter chronology. The
[Mobility House TransactionEvent schema](https://github.com/mobilityhouse/ocpp/blob/master/ocpp/v201/schemas/TransactionEventRequest.json)
distinguishes event and meter sample timestamps; the five-minute tolerance is
an application policy. Hardware interoperability remains unverified.
