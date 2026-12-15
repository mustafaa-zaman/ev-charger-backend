# Mandatory CSMS follow-up

Reviewed baseline `a8a973178dfb54453cdbc8a6216b58eabfa4a6b3`. Candidate application inventory and connector verification SHA `4741cda7dd2c2e83cee64c637ea5ad52d59db4e3`. Both runs use synthetic fixtures. [PR #21](https://github.com/mustafaa-zaman/ev-charger-backend/pull/21)

## Internal behavior and exact case boundaries

| Requirement | Evidence and remaining work |
|---|---|
| 2.0.1 C-50.1 onboarding, B07 FullInventory | A commissioned 2.0.1 charger with the existing Super Admin capability `fullInventoryOnBoot` receives `GetBaseReport` after an accepted Boot and timeout probe when the router and device are idle. The bounded, connection-scoped collector accepts the matching request ID and contiguous sequence, acknowledges after durable storage, and deduplicates matching part replay. It stores descriptors in existing `charger_events` and omits attribute values and custom data. The fixture covers a wrong request, an out-of-order part and a two-part completed report. Use the lab's required view of complete inventory before declaring this item. Manual `TC_B_13_CSMS` is C-50.2 and still requires an operator trigger. |
| 2.0.1 signed metering `TC_E_11_CSMS`, `TC_J_04_CSMS`, `TC_J_11_CSMS` | Existing protected TransactionEvent storage retains the signed meter envelope. The new fixture sends a signed-envelope shape at Ended after reconnect, checks retention and replay, and asserts existing energy and transaction completion. The envelope is synthetic. Crypto validation, DataSigned transaction-start mode, clock-aligned sampling and lab cases remain open. |
| Device credential rotation | 1.6J `TC_073_CSMS` and 2.0.1 `TC_A_09_CSMS` / `TC_A_10_CSMS` require device-side password update plus safe acceptance/rejection handling. Existing server-side credential rotation immediately revokes the old credential after the physical-work check. A separately authorized operator workflow needs staged credentials, accepted/rejected or uncertain outcome, reconnect proof, encrypted command payload and explicit revocation. |
| Firmware and certificates | 1.6J `TC_075_1_CSMS`, `TC_075_2_CSMS`, `TC_076_CSMS`, `TC_078_CSMS`, `TC_080_CSMS`, `TC_081_CSMS`. 2.0.1 Core `TC_L_*` and `TC_M_*` cases. Require typed firmware and certificate operations, authorized signed artifacts and a trust policy. A security notification alone cannot prove certificate installation or firmware state. |
| Secure diagnostics and security logs | 1.6J `TC_045_1_CSMS`, `TC_079_CSMS`. 2.0.1 `TC_N_25_CSMS`, `TC_N_34_CSMS`–`TC_N_36_CSMS`. Require a typed request, private upload location scoped to the request, correlated status, explicit retention and safe operator access. |
| Configuration, availability and charger control | 1.6J `TC_019_1_CSMS`, `TC_019_2_CSMS`, `TC_021_CSMS`, `TC_013_CSMS`, `TC_014_CSMS`, `TC_017_1_CSMS`, `TC_017_2_CSMS`, `TC_054_CSMS`. 2.0.1 `TC_B_06_CSMS`, `TC_B_09_CSMS`, `TC_B_20_CSMS`–`TC_B_22_CSMS`, `TC_B_42_CSMS`, `TC_B_44_CSMS`, `TC_G_*` availability and `TC_F_20_CSMS`. Require typed Super Admin operations, existing physical-work and lease fences, and station response evidence. |
| 1.6J Smart Charging | `TC_056_CSMS`, `TC_057_CSMS`, `TC_059_CSMS`, `TC_066_CSMS`, `TC_067_CSMS`. Require scoped profile and schedule controls, validated limits, the existing reservation and Start gates, and a charger/simulator schedule capture. |
| Applicable local/offline authorization | Retain existing managed charging admission. Use a known customer credential mapped to the correct tenant and authorized session, EVSE and connector. Buffered evidence can complete an already authorized transaction under existing chronology and replay checks. The lab and owner need to approve the operating policy for local RFID, cache, group/master authorization, local-list distribution and the PICS-required NoAuthorization scenario. The selected profile remains blocked if the required scenario conflicts with the owner policy. |

The proposed operator interface uses individually typed Super Admin operations and scoped result reads over the existing command and event models. Firmware sources, trusted certificate material, log upload destinations and permitted device configuration fields are separate policy inputs. No additional table is established as necessary. An approval request for the operator interface is pending.

## Receipt order and Prisma isolation

The earlier local fixture had `connector_status_history.created_at` 18.86 ms before `charging_devices.last_connected_at` for an AVAILABLE notification on the current connection. Both fields come from PostgreSQL on the gateway path, so the failed comparison does not establish a Mac-to-PostgreSQL wall-clock offset. The failure established that the application was using wall-clock ordering to infer ownership already known from the lease.

New accepted status history stores an internal lease marker in the existing metadata field. Charging and reservation admission and customer availability use the same current-epoch predicate. Tagged evidence from a predecessor fails even when its receipt time appears newer. Untagged history retains the legacy timestamp check. Receipt times still serve their independent purpose in timeout and reconciliation evidence. The WebSocket test inverts receipt time in both directions across current and replaced leases.

The local suite also reproduced a successful timeout probe whose result was discarded by the application-to-database timestamp comparison. Timeout discovery now records a PostgreSQL receipt timestamp after the lease fence. The reconciliation fixture observed a fresh status history row 100 ms before the synthetic incident it followed. Status history, actual late-start incident receipt and the operator observation ceiling now use PostgreSQL's receipt clock. Test observations and synthetic incident alerts use the same clock as the production comparisons. The existing deadline, fresh-observation and physical-evidence checks remain in force.

The captured local HTTP 500 included Prisma `P2028` on charger commissioning. A separate local commit reported 15.217 s elapsed against the existing 5 s transaction budget. The exact origin of the wall-clock stall was outside the recorded trace. The regression forces expiry after a transactional write, checks rollback and one attempt, and exercises the database permit afterward. The existing timeout applies throughout. Findings from the emulated fixture and VPS customer-admission HTTP 503s concern different boundaries.

## Official PICS and OCTT handoff

Use the official protected workbooks in Microsoft Excel. The workbook versions and hashes are recorded in the [certification scope](README.md). Microsoft Excel and a licensed OCTT test session were unavailable in this workspace. Spreadsheet defaults include vendor example selections and must be replaced with evidence-backed answers. The applicable selections prepared for review are below.

| Workbook | Sheet and cells | Proposed entry |
|---|---|---|
| 1.6J 3.0.8 | Profile selection `C4:C6` | Core Yes, Advanced Security No, Smart Charging selected as required scope with implementation pending |
| 1.6J 3.0.8 | Optional features `D5`, Additional questions `D5` | Profile 1 No. Boot Pending or Rejected configuration No. |
| 2.0.1 3.0.6 | Profile selection `C4:C7` | Core Yes, Advanced Security No, Smart Charging No, ISO 15118 No |
| 2.0.1 3.0.6 | Optional features `D33`, `D37:D39` | C-44 No. C-50.1 pending operator evidence and lab validation. C-50.2 No. C-61 No. |
| 2.0.1 3.0.6 | Additional questions `D5`, `D12` | AQ-12 Yes for the explicitly enrolled onboarding fixture after lab verification. AQ-16 Yes. |

Protected workbook submission fields, local authorization declarations and performance commitments remain pending. The OCA currently lists Starter for 2027. This round recorded zero official executions, with every official verdict **NOT RUN** in the 320-row matrix. [OCTT access](https://openchargealliance.org/test-tool/) · [Official PICS](https://toolbox.octt.openchargealliance.org/) · [Specifications](https://openchargealliance.org/my-oca/ocpp/)

## Reviewed source

CitrineOS correlates report progression using the request ID and continuation flag and persists device model data before confirmation. The STOSHI collector restricts the request to one authenticated connection and stores sanitized descriptors. SteVe supplies the charge-profile constraint and signed firmware request patterns. Mobility House and OCPP-RPC supply the serialized CALL and correlation patterns. OpenCPO shows separation of device PKI, security events and transactions. The OCA requirements govern case scope and responses. [CitrineOS report handler](https://github.com/citrineos/citrineos-core/blob/4fd7599b91c2fb6e6065e7c9b94be69880cced27/packages/ocpp/src/handlers/requests/2/notify-report-request-ocpp-2-handler.ts) · [SteVe Smart Charging](https://github.com/steve-community/steve/blob/f3eeda39e05e9bc9b527adfb1a374df6c9408615/src/main/java/de/rwth/idsg/steve/ocpp/task/SetChargingProfileTask.java) · [SteVe signed firmware](https://github.com/steve-community/steve/blob/f3eeda39e05e9bc9b527adfb1a374df6c9408615/src/main/java/de/rwth/idsg/steve/ocpp/task/SignedUpdateFirmwareTask.java) · [Mobility House](https://github.com/mobilityhouse/ocpp/blob/b141ce5e6ab8cac949f2304238d29805ed110e87/ocpp/charge_point.py) · [OCPP-RPC](https://github.com/mikuso/ocpp-rpc/blob/9a8ef4a5e85e39b5def30588ab0b8c7ff04aef7f/lib/client.js) · [OpenCPO](https://github.com/opencpo/opencpo-core/blob/b2d5ee8ce9d50a1e309660d5b67bbd6c084433b0/ocpp201/security.py)

## Matched performance investigation

The historical 355/400 and 344/400 results had 45 and 56 customer-lane rejections. Every admitted Start in those runs reached the charger simulator, followed by a dispatched Stop and completed session. The 11-session difference occurred before command dispatch. Peak customer queue depth was 193–194 in both sets.

Alternating A/B/B/A batches used fresh PostgreSQL clones on the same isolated VPS listener, a ten-connection application pool, five CALL slots and the existing CPU and memory limits. A is exact `f8e8982defd8d843524ede4c66353096a0bc9599`. B is exact `4741cda7dd2c2e83cee64c637ea5ad52d59db4e3`. The latter includes the connector epoch and inventory changes. Later receipt-clock corrections have their own CI revision and were outside this timed run.

| Scenario | Completed / offered Start | Start / Stop dispatch p95 | HTTP 503 / 500 |
|---|---:|---:|---:|
| A, 200 × 2 | 353 / 400, individual waves 164 and 189 | 13.303 s / 6.808 s | 47 / 0 |
| B, 200 × 2 | 358 / 400, individual waves 188 and 170 | 13.337 s / 6.861 s | 42 / 0 |
| B, 10 | 10 / 10 | 0.800 s / 0.181 s | 0 / 0 |
| B, 50 | 50 / 50 | 3.906 s / 0.947 s | 0 / 0 |
| B, 100 | 100 / 100 | 7.097 s / 3.086 s | 0 / 0 |
| B, sustained 30 | 30 / 30 | 0.221 s / 0.048 s | 0 / 0 |

Customer admission explains all matched 200-request failures. Rejected HTTP calls took 2.283–2.366 s from offer, which includes authentication and work before the two-second admission wait. Both builds reached a customer queue depth of 193. The measured waits overlap and the direction of the difference reversed between pairs. The old 11-session decline did not reproduce as a consistent application regression under this paired retest. These observations do not identify every source of run-to-run scheduling variance. No reserved protocol or Stop rejection, HTTP 500 or incomplete admitted lifecycle occurred in the paired runs.

All 30 sustained SSE streams reached terminal state. Meter-send-to-visible p95 was 1.998 s for 90 sampled observations, with 30 values coalesced or missed by periodic snapshots. The separate ACK crash test passed both OCPP versions with two proven-unsent and two uncertain requests and zero duplicate frames, physical starts or invoices. The high-concurrency performance gate remains **NO-GO**. [Sanitized per-trial evidence](follow-up-staging.json.gz), SHA-256 `00e33aa1331715fe1714d41d7cf2a8b83d6ee63d916ac334634a3d9a49cdfffd`.

## File review guide

| File | Justification |
|---|---|
| `src/modules/ocpp/connector-start-eligibility.ts` | Shared current-lease predicate for hardware evidence with legacy history compatibility. |
| `src/modules/ocpp/ocpp-device.repository.ts` | Atomic receipt clocks, connection metadata and bounded sanitized inventory persistence. |
| `src/modules/ocpp/ocpp-gateway.service.ts` | Opt-in GetBaseReport, request correlation, safe NotifyReport acknowledgements and timeout receipt attribution. |
| `src/modules/stations/stations.service.ts` | Reuses the charging and reservation evidence rule in customer availability. |
| `src/modules/ocpp/ocpp-pending-start.service.ts` and `src/modules/ocpp/ocpp-transaction.repository.ts` | Compare operator observations and late-start incidents using the database receipt clock. Existing physical-evidence conditions continue to apply. |
| `scripts/verify-ocpp-websocket.ts`, `scripts/verify-ocpp-leases.ts` and `tests/connector-start-eligibility.test.ts` | Receipt skew and replacement, onboarding with rejection and replay, signed-envelope preservation, transaction rollback and lease coverage. |
| Certification README, case matrix and this evidence set | Align workbook guidance and case boundaries with the implemented and measured behavior. |

Runtime advisory review found one low-severity finding in minimatch, with zero moderate, high or critical findings. The local PostgreSQL driver emitted a queued-query deprecation warning in the customer fixture. Authority and protocol evidence are evaluated independently of that warning. The tested launch remains an internal candidate and every lab case remains pending.
