# Mandatory CSMS follow-up

## Operator workflows and signed transaction evidence

Operator routes are under `/api/v1/admin/chargers/{id}/operations`. POST requests require a Super Admin session and `Idempotency-Key`. Swagger describes each request independently. The durable worker rechecks the actor, device, profile-2 credential, lease, expiry and relevant physical state at the serialized socket boundary. `GET {operationId}` reports the device's acknowledgement and any correlated progress. An acknowledged request and a completed device operation have separate evidence.

| Operation | Route suffix and behavior |
|---|---|
| Device credential rotation | `credential-rotation` sends `AuthorizationKey` in 1.6J or `SecurityCtrlr.BasicAuthPassword` in 2.0.1. The replacement is hashed and staged, and the outgoing secret is encrypted in the outbox. Rejection retires the staged key. Acceptance retires the key that owned the connection. An uncertain send keeps both eligible for recovery until a new authenticated connection proves which key the charger installed. |
| Signed firmware | `signed-firmware` takes `artifactId`, `retrieveAt` and optional `installAt`. An approved artifact supplies the HTTPS location, signing certificate and detached signature. The charger verifies the artifact. Only the device and request that received it can report that operation's status. |
| Certificates | `certificates/install`, `certificates/list`, `certificates/delete` and `certificates/deliver-signed` map to the OCA messages. The `certificateSigning` capability enables requests from the authenticated station. OpenSSL checks the CSR signature and the expected station identity. The authorized operator retrieves `certificate-requests/latest`, signs it with the approved CA and provisions its chain. Delivery verifies the approved chain against the request public key and authenticated station identity. The CSMS holds no signing private key. |
| Diagnostics | `secure-log` uses GetLog with a device-scoped private HTTPS destination. `diagnostics` supports 1.6J GetDiagnostics. Status responses omit the upload credential. Download and retention policy remain with the configured private storage system. |
| Device configuration and control | `configuration/read`, `configuration/write`, `availability`, `reset`, `unlock`, `trigger` and `clear-cache` use explicit argument validation and schema checks for the device protocol. The configuration write allowlist excludes credentials, network profiles and offline authorization controls. |
| 1.6J Smart Charging | `charging-profiles/set`, `charging-profiles/transaction`, `charging-profiles/next-start`, `charging-profiles/clear` and `charging-profiles/composite`. A running TxProfile requires the existing physical transaction and matching connector. The next-start profile attaches only to an authorized customer Remote Start and is consumed in that transaction. |

`OCPP_OPERATOR_ARTIFACTS` is a deployment-owned JSON map keyed by artifact reference. Every entry includes `deviceId`. Firmware entries use `location`, `signingCertificate` and `signature`. Private diagnostic destinations use `location`. Preapproved root certificate and signed-chain entries use `certificate` and `certificateChain`, respectively. Keep signed upload URLs in deployment configuration and give them an expiry and storage scope specific to the job. Certificate-request processing also requires the platform OpenSSL executable.

QR and Start use the same unresolved cancellation lookup and check the active credential for the current lease. The app's existing billing and authorization boundaries remain in use. Signed-meter register binding checks the pinned device and connector, OCMF `MS`, the authorized transaction token hash, pagination and the timestamp and exact decimal value of each import-register boundary. `GS` identifies the gateway. Binding produces audit evidence and leaves numeric billing calculations in the existing lifecycle.

Primary implementation references cover typed message endpoints, CSR processing, request-correlated firmware and log outcomes and Smart Charging. Use the OCA specifications when station behavior differs from a reference. The disposable fixture uses a test CA, signed sample data and synthetic upload destinations. Official OCTT execution still requires a licensed tool session and the applicable lab profile. [CitrineOS](https://github.com/citrineos/citrineos-core) · [OCA specifications](https://openchargealliance.org/my-oca/ocpp/) · [SAFE OCMF](https://github.com/SAFE-eV/OCMF-Open-Charge-Metering-Format/blob/master/OCMF-en.md)

## Recovery and scheduled controls

- **1.6J credential rotation** sends a 40-character hexadecimal `AuthorizationKey` in ChangeConfiguration and verifies the 20 decoded password bytes in HTTP Basic. Existing provisioned passwords and 2.0.1 BasicAuthPassword remain valid in their original representation.
- **Firmware status** correlates the device and request ID. A terminal device failure received before the command ACK retains its error code, completion time and event. An ACK records receipt independently. A failed or uncertain firmware job holds new work while it awaits verified recovery.
- **Manual recovery** uses `POST {operationId}/reconcile-firmware` or `POST {operationId}/reconcile-credential`. Both require a Super Admin, an ISO 8601 `observedAt` with timezone and an incident `evidenceReference`, which is hashed in the audit. Firmware requires the independently observed `firmwareVersion` and `verifiedNoPendingUpdate: true` after checking the station for queued installs and downloads. Credential recovery requires `verifiedCredentialRollback: true` after confirming the original credential is persisted on the station. The server verifies a current authenticated lease, a reconnect after the send and fresh Available reports received after the observation for every port. Firmware additionally requires a matching version in the latest accepted BootNotification on that lease. Credential rollback requires a reconnect using the original credential and retires the candidate. A successful candidate reconnect proves rotation through the existing credential path. The original result, alerts and timestamps remain in history. Recovery adds linked evidence and never issues another command.
- **Active availability and Reset** allow ChangeAvailability Inoperative during verified physical charging in both versions, and OCPP 2.0.1 Reset OnIdle. Prospective starts, unresolved physical evidence and existing protected reservations still block dispatch. A Scheduled reply leaves the charge and billing paths intact and holds new admission pending physical completion and current hardware status. The 2.0.1 reset requires a ScheduledReset boot and fresh Available status for the configured ports. The policy rejects Immediate, Hard and Soft resets while charging.

| OCA case | Local scenario and official disposition |
|---|---|
| 1.6J TC_073_CSMS and 2.0.1 TC_A_09_CSMS / TC_A_10_CSMS | Simulated device-side update, rejection and authenticated reconnect. The 1.6J reconnect uses decoded bytes and rejects the hex text for the newly rotated credential. Official verdict pending. |
| 1.6J TC_075_1_CSMS and 2.0.1 signed update cases | Correlated terminal firmware failure before the CALLRESULT, followed by guarded operator recovery in WebSocket and HTTP regressions. Official verdict pending. |
| 2.0.1 TC_B_21_CSMS, TC_G_11_CSMS, TC_G_14_CSMS and TC_G_17_CSMS | Local coverage of OnIdle and EVSE, station and connector Inoperative during a physical transaction, including post-stop evidence. Connector scope uses `port` as the EVSE number and optional `connectorId`. Official verdict pending. |
| 2.0.1 TC_B_22_CSMS | The reviewed revision rejected Immediate during EnergyTransferStarted. The subsequent capability-gated simulator path is recorded below. |
| 1.6J TC_013_CSMS and TC_014_CSMS | The simulator exercises idle Hard and Soft reset with authenticated boot, controller status and connector status. Active-transaction Hard and Soft scenarios in the test book target the charging station. The backend rejects both types while charging. Official verdict pending. |

See the case book and the versioned OCPP specifications for charger responses and lab case selection. [OCA 1.6J OCTT case book](https://openchargealliance.org/wp-content/uploads/2026/03/CompliancyTestTool-TestCaseDocument.pdf) · [OCA OCPP specifications](https://openchargealliance.org/my-oca/ocpp/)

## Final device and certification pass

- **Immediate Reset** uses the existing Super Admin Reset route. Active OCPP 2.0.1 requests require `confirmActiveReset: true`, the existing capability registry's verified `immediateReset` capability, a current authenticated lease, and verified physical transactions. Pending Starts, unresolved physical evidence and protected reservations block dispatch. The operation waits for physical Ended evidence, an accepted RemoteReset boot and fresh status from all ports. Occupied remains ineligible for new charging absent separate qualifying evidence. The simulator selects its own charger and validates that an ACK issues zero invoices and duplicate final evidence produces exactly one invoice.
- **Scheduled control recovery** keeps the historical UNKNOWN wire outcome. Verified end and current-epoch port evidence can clear the operational hold and append a linked resolution to the existing alert. They can arrive in either order. An absent target mapping cannot satisfy the proof.
- **TriggerMessage and certificates** use the existing typed operator APIs. OCPP 2.0.1 transaction triggers support station and EVSE scope during verified charging. Incoming TransactionEvent continues through transaction correlation and meter validation. Certificate inventory supports all types, ManufacturerRootCertificate and a successful empty NotFound result. Certificate deletion was excluded from the physical device pass.
- **Compatibility** was checked using the deployed main OpenAPI document and the generated candidate document. All 76 public and customer operations matched by method and path, with identical parameter descriptors and response codes. The candidate uses the existing migrations and the same charging and billing records.
- **Production precheck** identified deployed main `f8941b581f568168d39b2a14938e512353e97f7d` with the OCPP worker enabled and 24 applied migrations on the existing Neon database. STOSHI-TEST authenticated as OCPP 1.6J on epoch 113796. The recorded Available report predated that connection, and current-epoch connector evidence was absent at the 14:45 PKT check. An active issued QR record existed, with only its irreversible hash stored in PostgreSQL. A physical transaction requires the approved customer authentication, the issued QR payload, and a confirmed vehicle or test load. Candidate simulator results are independent of that physical precheck.

### Lab submission gates

Record the selected protocol versions and profile declarations in the official CSMS PICS. Submit the exact candidate SHA and build package, lab access instructions, valid TLS trust chain, separate test station and customer identities, an approved synthetic test database, and instructions for securely provisioning test credentials and signed meters. Confirm lab routing to an isolated CSMS. Supply the 320-case matrix, official OCTT run logs and the deployment-specific offline authorization, customer-data retention and diagnostic storage policies. Cases flagged `Deferred firmware` stay visible for the lab if required for the selected profile. [OCA lab and certification procedure](https://openchargealliance.org/certification-program/) · [Official PICS and OCTT Toolbox](https://toolbox.octt.openchargealliance.org/)

Local/offline authorization remains restricted to previously approved transactions. The selected-profile cases for new local or cached authorization require a credential distribution and revocation policy. CustomerInformation and NotifyCustomerInformation need a tenant-bound subject mapping and an approved retention/deletion policy. Signed meter support requires an enrolled meter key and an accepted format on the actual station. The matrix records the outstanding case IDs; licensed OCTT access and lab adjudication remain pending.

Outstanding qualification groups include manual FullInventory (`TC_B_13_CSMS`, C-50.2), Reset per EVSE (`TC_B_25_CSMS`–`TC_B_27_CSMS`, C-13), MeterValues triggers (`TC_F_11_CSMS` and `TC_F_12_CSMS`, C-29.1), and local/offline authorization (including `TC_C_08_CSMS`, `TC_C_20_CSMS` and `TC_C_39_CSMS`). Customer information cases `TC_N_27_CSMS`–`TC_N_32_CSMS` need an approved privacy policy. Certificate deletion cases `TC_M_20_CSMS` and `TC_M_21_CSMS` need an isolated test station and a lab-approved certificate chain. The signed-meter cases `TC_E_11_CSMS`, `TC_J_04_CSMS` and `TC_J_11_CSMS` still require lab evidence. C-29.2 has internal simulator coverage for `TC_F_13_CSMS` and `TC_F_14_CSMS`. These are evidence-backed PICS inputs, with the final profile declaration pending lab scope and official runs.

### December 16 follow-up

The approved production account completed Email OTP and its authenticated profile reported an active Super Admin role. OTP request, verification, and profile returned HTTP 202, 200, and 200. At 15:05 PKT, STOSHI-TEST had a live connection, but its last connector report was from 14:12 PKT, before the current connection began at 14:31 PKT. The charger status endpoint returned `UNKNOWN` for the connector, and the reservation-slots endpoint returned zero slots. One existing active QR record was present. Its raw payload and confirmed onsite test load remained outstanding, leaving physical Start, Stop, and end-to-end timing unmeasured.

The simulator covers idle UnlockConnector, ClearCache accepted and rejected outcomes, Heartbeat and MeterValues triggers, StatusNotification and NotImplemented responses, and idle ChangeAvailability at station, EVSE and connector scope. OCPP 2.0.1 `NotifyEvent` stores a bounded diagnostic summary under the authenticated connection lease. Only `StatusNotification` updates connector state. The local case evidence informs C-11 (idle unlock) and C-29.5 (status triggers). C-29.1 still needs the all-EVSE case `TC_F_12_CSMS`; the official test narrative omits `evseId`, while the official request schema requires it. Resolve that discrepancy with the lab before declaring full coverage. The remaining case statuses and firmware deferrals are tracked in the [CSMS case matrix](csms-case-matrix.csv).

### Non-firmware mandatory case follow-up

This pass started with 22 rows classified as mandatory for a mandatory feature and missing workflow. The seven rows below now have local WebSocket case evidence. The other 15 retain their missing-workflow assessment. Official verdicts remain `NOT RUN`.

| Case | Local evidence |
|---|---|
| 1.6J `TC_061_CSMS` | The existing Super Admin ClearCache operation sent an empty request and persisted the authenticated station's Accepted result. |
| 1.6J `TC_042_2_CSMS` | The Super Admin local-authorization version operation sent GetLocalListVersion and returned zero from the empty-list response. The same read is supported in 2.0.1. It uses the existing outbox and performs no local list update. |
| 2.0.1 `TC_M_01_CSMS`, `TC_M_02_CSMS`, `TC_M_05_CSMS` | The simulator acknowledged installation of a fixture CSMS root and manufacturer root and returned Failed for a separate CSMS-root request. The API returned the attributed results without certificate contents. |
| 2.0.1 `TC_M_20_CSMS`, `TC_M_21_CSMS` | The simulator returned a certificate hash through GetInstalledCertificateIds. The next DeleteCertificate carried that exact hash and persisted Accepted for SHA256, SHA384 and SHA512 and Failed for a separate SHA256 run. All trust changes were confined to simulated station responses and the disposable database. |

| Remaining case IDs | Qualification input |
|---|---|
| `TC_043_3_CSMS`, `TC_043_4_CSMS`, `TC_043_5_CSMS` | Approve which credentials a device may use for local admission, how list versions and revocation are managed, and how reservations and tenant access stay enforced while disconnected. |
| `TC_C_08_CSMS`, `TC_C_20_CSMS` | Qualify the pre-session Cached IdToken exchange at the test book's ParkingBayOccupancy start point. Current TransactionEvent authorization matches a persisted physical transaction. These cases use Updated before that correlation and need an approved source and scope for the cached identity. |
| `TC_C_39_CSMS`, `TC_C_47_CSMS`–`TC_C_49_CSMS` | Define the tenant-scoped GroupId and Master Pass assignment and revocation policy, including which users may stop another user's verified transaction and on which devices. |
| `TC_N_27_CSMS`–`TC_N_32_CSMS` | Define how verified customer identities map to charger-held records and who may read or clear them. The workflow needs policy for correlation, access, removal and retention of free-text device reports. |

For formal qualification use the official protected CSMS PICS 3.0.8 (1.6J) and 3.0.6 (2.0.1). Record the final answers for Security Profile 2 together with the exact candidate SHA. Export the applicable list from the completed workbooks and import it in OCTT PICS mode. Use a dedicated station and customer, a synthetic database, and test-only certificate material for the install and delete cases. Run the selected cases and retain the OCTT Certification Log Package for the lab. The product declarations and tool session are outstanding. Confirm with the lab how the deferred firmware cases affect the selected profiles. [OCA PICS and OCTT Toolbox](https://toolbox.octt.openchargealliance.org/) · [OCA certification procedure](https://openchargealliance.org/certification-program/) · [Official OCPP specification and test cases](https://openchargealliance.org/my-oca/ocpp/)

### Physical charger follow-up

The existing production release `f8941b581f568168d39b2a14938e512353e97f7d` accepted 44 heartbeats between the 14:31:21 PKT reconnect and the 15:16 PKT database read. The live lease had renewed. The last connector report was received at 14:12:37 PKT. No connector report was persisted on the current connection, and the deployed Swagger document contains no TriggerMessage operation.

The existing Super Admin API issued a separate connector-scoped test QR (HTTP 201). Customer QR resolution returned HTTP 200 in 2.071 seconds and matched the physical connector, with `canStart=false` and `CHARGER_OR_SLOT_UNAVAILABLE`. Reservation slots returned zero. The test QR was revoked through the existing API and the original QR was preserved. No charging command or new physical transaction was issued in that check.

## Follow-up to reviewed SHA `14857389c5d0f64aae46d2f6b17e31d4975b53d5`

| File | Purpose |
|---|---|
| `connector-start-eligibility.ts`, `ocpp-pending-start.service.ts` | Recovery ranking and final decisions use the same current-epoch status receipt as hardware admission. Automatic recovery compares the exact database receipt against the acknowledged command deadline. Operator recovery also requires a receipt after the observation and any pending physical incident. The shared admission query reads the controller, incident and connector evidence in one database round trip. |
| `device-lifecycle-lock.ts`, `ocpp-connection-lease.service.ts` | Recovery serializes against lease generation changes and share-locks the current lease row while establishing the physical outcome. |
| `ocpp-inventory-collection.ts`, `ocpp-device.repository.ts`, `ocpp-gateway.service.ts` | Record a durable request, deadline and sanitized parts under the existing charger events model. Only contiguous parts for the current request and socket can complete a report. An incomplete or interrupted attempt remains visible. The idle charger can make one retry on the same socket with a new request ID. Reconnects can start a fresh collection. |
| `admin-read.service.ts` | The existing Super Admin charger status response exposes `fullInventory` after a collection attempt. The projection distinguishes pending, timed-out, interrupted and completed attempts. It exposes descriptors and excludes attribute values and custom data. |
| `ocmf-signature.ts`, `ocpp-audit.ts`, `ocpp-transaction.repository.ts`, `transaction-evidence.ts`, `env.ts`, `.env.example` | Validate OCMF ECDSA signatures against an independently provisioned meter key in `OCPP_OCMF_TRUST`. Bind the trust anchor to a device ID and meter serial. Store the verification result in the protected audit record. For OCPP 1.6J, keep `SignedData` envelopes out of numeric meter normalization. Existing numeric transaction boundaries and invoice rules continue to apply. |
| `verify-ocpp-websocket.ts`, `connector-start-eligibility.test.ts`, `pending-start-timeout.test.ts` | Exercise stale epochs during recovery, missing inventory parts and retry, Super Admin access, signature verification and invalid signatures. Keep the existing lifecycle and authorization assertions. |

`OCPP_OCMF_TRUST` accepts a JSON array of entries with `deviceId`, `meterSerial` and `publicKeySpkiBase64`. Source each public key from the certified meter or an independently verified inventory. A key carried by a charger can be checked against that anchor and never establishes trust. `SIGNATURE_VERIFIED` attests to the signed bytes. Transaction-level metrology still needs laboratory verification of signed start and end continuity, register binding, meter applicability and the signed-data formats of the target hardware. [OCA signed meter guidance](https://openchargealliance.org/wp-content/uploads/2025/05/signed_meter_values-v10-1.pdf) · [SAFE OCMF specification](https://github.com/SAFE-eV/OCMF-Open-Charge-Metering-Format/blob/master/OCMF-en.md)

### Prisma transaction stall reproduction

On the exact reviewed SHA with emulated PostgreSQL 16, a Start request entered its transaction and Prisma failed at the device-validation read with `P2028` after 5.936 s against the existing 5 s budget. The same PostgreSQL backend had already returned the RLS context query in 0.952 s, the user lookup in 0.589 s, the connector lookup in 0.872 s, the device advisory lock in 0.449 s, the locked connector read in 1.501 s and the idempotency lookup in 0.670 s. Those completed calls account for 5.033 s of client-observed PostgreSQL round trips. In a separate run with that emulated cluster still busy, even the native database took 3.588 s to establish a new driver checkout when the driver's queue was empty. The exact historical 15.217 s commit remains outside the recorded trace. The fresh reproduction establishes an environment-sensitive database round-trip bottleneck before command admission. The timeout and rollback semantics are retained.

### Worker capacity investigation

The reviewed five-slot, ten-connection workload offered 200 simultaneous starts with tracing enabled. Of 200 offers, 151 completed, and 49 were rejected by customer admission. Every admitted Start and Stop dispatched and completed. Start request-to-first-ranked-selection p95 was 12.452 s and Stop was 6.180 s. Ranked-selection-to-wire p95 was 0.282 s and 0.145 s, respectively. The driver checkout p95 rounded to 0 ms and peaked at 39 ms. The observed delay was in work queued before the dispatch rank and customer admission, with only one PostgreSQL lock waiter sampled. The eligibility query consolidation reduces round trips, but this benchmark still has a dispatch backlog.

Without instrumentation, the same exact SHA completed 177/200 at five slots and 184/200 at twelve. Start p95 changed from 12.661 s to 10.920 s and Stop p95 changed from 6.492 s to 6.799 s. Customer HTTP 503s fell from 23 to 16. With Stop slower and both p95 targets missed, the default remains five slots.

The candidate recorded 17 SQL calls in every traced final Start fence, down from 19 for 1.6J and 18 for 2.0.1. At five slots, the candidate completed 174/200 offers with tracing and 190/200 without it. The two Start p95s were 14.144 s and 13.824 s, and the Stop p95s were 7.321 s and 7.234 s. Each admitted Start and Stop dispatched. The incomplete offers were customer HTTP 503s. The shorter fence did not remove the burst backlog.

The paced candidate run completed 30/30 lifecycles with Start and Stop p95 at 0.206 s and 0.066 s. All 30 SSE streams reached a terminal state. The p95 for 90 visible meter snapshots was 2.000 s from send, and 30 samples were coalesced or missed by periodic snapshots. The ACK-crash scenario covered both versions and recorded two proven-unsent and two uncertain commands, with zero duplicate frames, physical starts or invoices.

### Remaining certification requirements

Operator-triggered firmware, certificates, charger-side credentials, secure logs, configuration and control, Smart Charging and manual inventory require typed entry points and deployment trust inputs. The narrowly scoped API approval remains pending. The 320 official OCTT verdicts remain `NOT RUN`. The official protected PICS files still require a compatible Excel session, approved product declarations and the lab's applicable-case selection.

## Earlier implementation and baseline comparison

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
