# PR #21 correction and audit log

This file consolidates six former per-round records. Their findings, tables, hashes, SHAs and
caveats are preserved below; only the repeated scope disclaimer was merged into this header.

**Scope of every record below:** synthetic local PostgreSQL and authenticated WebSocket
fixtures. None is an official OCTT result, an OCA certification verdict, a production
observation or a physical charger qualification. The 320 certification cases remain
**NOT RUN** ([matrix](certification/csms-case-matrix.csv)).

**Current-status note (CustomerInformation).** Round 5 lists TC_N_27–N_32 as an open
workflow. Since then the operator `customer-information` command, correlated report
tracking and tests were added (see `src/modules/ocpp/ocpp-customer-information.ts`).
That is still internal evidence only; customer data is deliberately not stored, which limits
the privacy-reporting workflow, and the 256-part report bound is an implementation safety
limit, not an OCPP requirement.

| Section | Former file | Git blob (SHA-1) |
| --- | --- | --- |
| Round 2 | `round2-correction-evidence.md` | `c96a7f34dc4acddc337109b72dff66c0e7e4cc91` |
| Round 3 | `round3-audit-corrections.md` | `4a343cf2d7e3a526965b39c75fe07aa632f576f0` |
| Round 4 | `round4-audit-corrections.md` | `f138994511423eda1b06eefd2f9bd2e34280bbf2` |
| Round 5 | `round5-case-closure.md` | `babf9c462d74405d8f250391c3fa13621db7affe` |
| Round 6 | `round6-targeted-corrections.md` | `dc6e1e7e42efb16ce64760e1c0ec4b10554c52fd` |
| HTML audit | `audit-html-follow-up.md` | `0dcc8745f87eb4c417680bdc616e5f68269052a1` |

## Round 2 — correction verification (2026-12-17)

| Area                          | Before correction                                                                                                      | After correction                                                                                                                                                                                   |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Connection handover           | A queued CALL could write on an older socket after B acquired the lease; failed B confirmation retained its lease      | Router checks the exact socket, credential, and epoch synchronously before writing; failed confirmation conditionally releases only its own epoch. Isolated handover tests pass for both versions. |
| Start capability              | Revoking either RemoteStart or RemoteStop after enqueue did not veto the final send                                    | Final transaction gate checks both current verified capabilities; authenticated WSS tests pass for both versions.                                                                                  |
| Credential rotation           | RebootRequired revoked the staged key while retaining an unresolved operation                                          | Staged key remains recoverable; authenticated new-key reconnect promotes once, retires old key, and closes the alert. Normal Accepted and credential-cap tests pass.                               |
| Retryable progress            | A transient InternalError was cached as a final response; changed same-ID body could bypass its original fingerprint   | Exact same-ID retry remains possible and changed body is rejected; unit and WSS retry tests pass.                                                                                                  |
| Reset                         | Idle 2.0.1 Immediate reset was classified as scheduled                                                                 | Requested reset mode is persisted separately from active-transaction interruption permission; authenticated RemoteReset evidence test passes.                                                      |
| Signed meter                  | Intermediate error, conflicting envelope, out-of-order pages, and nonmonotonic samples could be overlooked             | Complete OCMF envelope and page sequence are verified; synthetic ECDSA positive and negative tests pass. Unsupported evidence remains unverified.                                                  |
| Controller ordering and clock | Equal-timestamp Faulted/Available could depend on receipt order; app-clock ACK conflicted with DB-clock status receipt | Equal-time controller evidence conservatively blocks new work; RemoteStart/Stop ACK uses the database clock. PostgreSQL and WSS tests pass.                                                        |
| Reservations and recovery     | Slots ignored applicable holds/capabilities; contradictory never-sent command evidence could fail a session            | Search and creation share current admission/capability checks; recovery requires absent send/ACK/completion markers under lock. PostgreSQL tests pass.                                             |
| Smart Charging                | Missing 1.6J composite schedule was reported usable; expired staged start profile could reach the socket               | Wire status is retained separately from usable schedule; expired profile is blocked at final send. Unit and WSS tests pass.                                                                        |

Local checks at this revision before the final commit: `npm run build`, `npm run typecheck`, `npm run lint`, 91/91 unit tests, protocol coverage (100% lines, 98.48% branches), fresh disposable PostgreSQL charging/reservation/lease/auth suites, and full authenticated 1.6J/2.0.1 WSS suite. The WSS suite includes internal 1.6J certificate install/list/delete fixtures with SHA256, SHA384, and SHA512 hashes. The certification matrix remains **NOT RUN** for all 320 official cases.

The local Docker Desktop VM has 3.813 GiB available. The image build was killed with exit 137 during TypeScript compilation with both the existing build command and a temporary 2 GiB compiler-heap limit. The repository Dockerfile was left unchanged because neither attempt proved a packaging correction. An image built on a larger CI runner still requires verification.

Outstanding product or laboratory decisions are tracked in `mandatory-follow-up.md`. Offline charging, GroupId/Master Pass, certification profile selection, and customer-data retention remain subject to the approved policy. No production deployment or physical charger test was performed for this correction set.

## Round 3 — audit corrections (17 December 2026)

| Audit finding | Correction | Regression evidence |
| --- | --- | --- |
| A late 2.0.1 ReserveNow/CancelReservation reply reopened a terminal reservation | Serialize reservation command decisions with the device lifecycle lock. Recheck station removal evidence, booking status and current capabilities before fee effects. Retain uncertain replies for reconciliation. | `verify-reservations.ts` covers Removed/Expired, reply ordering, capability changes and PAID invoice preservation. `verify-ocpp-websocket.ts` covers authenticated station notification/reply ordering. |
| ReserveNow ignored capability revocation at final send | Recheck all four verified reservation and remote-control capabilities under the same lifecycle lock at claim and final send. | Reservation verification exercises each capability for both protocol versions. |
| Automatic ConnectionTimeOut discovery trusted ambiguous or wrong-target results | Require one exact 1.6 key or one full 2.0.1 target and current socket/epoch ownership before accepting or storing the value. | `pending-start-timeout.test.ts` covers duplicates, unknown key, Target/Actual, instance and case; WSS reconnect coverage checks current epoch. |
| Signed OCMF error-only records were masked by later valid readings | Latch invalidating signed-page error evidence before register filtering. | `ocpp-transaction-evidence.test.ts` covers error-first page sequence. |
| A 1.6 charging profile could expire between validation and socket write | Bound final PostgreSQL dispatch marker and socket deadline by the earlier profile/command expiry. | WSS final-send profile-expiry regression. |
| Transient inbound Start InternalError remained cached | Permit exact-fingerprint StartTransaction and TransactionEvent Started replay under existing durable idempotency rules. | Authenticated WSS transient-error replay tests for both versions. |
| Recovered sent Start retained an open command alert | Resolve only the linked alert after durable, correlated `TRANSACTION_STARTED`; keep original command/alert history. | Disposable PostgreSQL charging-evidence test checks one resolution and unchanged UNKNOWN history. |
| Reservation alert count and owner notice omitted new events | Include reservation reconciliation in backlog; notify only actual terminal station removal/expiry. | Reservation PostgreSQL assertions and operations snapshot checks. |

Verification at this correction set: typecheck, lint, build, 92/92 unit tests, fresh 24-migration reservation and charging PostgreSQL suites passed. The local WSS suite passed the new reservation ordering, Start retry, final-gate and fresh 1.6J/2.0.1 charging cases. Its later operator fixture lost its socket after the host clock jumped during the run; the full WSS suite therefore has **no local pass** at this SHA. Hosted CI must independently pass before review.

No migration, public API, dependency, payment or production change is included. Official 320-case OCTT verdicts remain **NOT RUN**. Final image smoke, matched load measurements, lab TLS evidence and owner policy decisions remain separate acceptance gates.

## Round 4 — reservation and protocol audit corrections

| Finding | Correction | Regression |
| --- | --- | --- |
| R1: first ReserveNow acceptance after the booking window could create a fee and no-show | Bound final command marker and socket deadline by the booking end. Recheck the locked booking, token, organization and station at reply time; retain a late accepted reply for reconciliation without billing. | `verify-reservations.ts`: both protocol versions, late reply and no invoice. |
| R2: proven-unsent ReserveNow left a pending booking and active token | Existing reservation reconciliation releases only a matching, never-sent command under the device lock, after excluding other commands, physical evidence, sessions and unresolved replies. Preserve command and alert history. | `verify-reservations.ts`: rejected and expired-before-send for both versions; repeat reconciliation is idempotent. |
| R3: timeout configuration write retained an old timeout proof | Invalidate the proof before sending the write, fence in-flight reads by their probe start time, and request a fresh scoped readback on the current connection. | `verify-ocpp-websocket.ts`: 1.6J and 2.0.1 operator configuration/readback. |
| R4: 1.6J QR allowed an expired staged start profile while Start rejected it | QR and Start call the same profile validator. Authorized profile replacement permits confirmed future bookings while still blocking pending or active bookings and charging sessions. | `verify-ocpp-websocket.ts`: expired profile, QR/Start agreement, invalid replacement and valid replacement. |
| R5: signed OCMF could accept missing or unassigned identity type | Require a supported assigned identity type, stable type and format version across signed pages. Keep signature and billing validation separate. | `ocpp-transaction-evidence.test.ts`: signed positive, missing, denied, changed type and unsupported format. [OCMF specification, Tables 4 and 17](https://github.com/SAFE-eV/OCMF-Open-Charge-Metering-Format/blob/master/OCMF-en.md). |
| R6: Start command alerts stayed open when evidence preceded the alert or when the command was proven unsent | Resolve only linked, correlated command alerts after durable physical start or never-sent recovery. Preserve original events. | `verify-charging-evidence.ts`: late alert order, repeat recovery and never-sent alert. |
| R7: terminal station status repeats created duplicate owner notice and finance review | Owner feed requires a confirmed-to-terminal transition. Keep one open same-reason review while retaining station audit events. | `verify-reservations.ts`: Removed/Expired ordering and idempotence. |
| R8: queued timeout discovery could write on a replaced socket | Final router send checks current socket, connection epoch, credential and lease immediately before writing. | `verify-ocpp-websocket.ts`: queued discovery with connection handover for both versions. |
| R9: transient storage errors for progress meters remained cached | Allow exact frame retry after InternalError for MeterValues and 2.0.1 TransactionEvent Updated. Existing message fingerprint and durable evidence checks still reject changed frames. | `verify-ocpp-websocket.ts`: transient failure, exact replay and changed-body rejection. |

Local verification at this correction set: typecheck, lint, build, 92/92 unit tests, OCPP schema and adapter suites, and selected protocol coverage (100% lines, 98.48% branches). Freshly migrated disposable PostgreSQL reservation and charging-evidence suites passed. The final authenticated WebSocket simulator run passed 55 named 1.6J/2.0.1 scenarios, including timeout readback, queued socket handover, fractional metering and optional transaction replay.

Earlier local WSS runs failed on synthetic timestamp ordering when the local Docker receipt clock stepped backwards relative to the application clock. The affected fixtures now derive physical observations from durable database timestamps and wait for the receipt clock. No production validation or chronology check was weakened. Only the final clean run is counted as a pass.

No table, migration, public API, dependency or payment change. Production and the physical charger were not touched. Exact final SHA and hosted CI results are recorded in the PR after verification. Actual TLS, image smoke, matched-load performance and official OCTT/lab results remain separate checks.

## Round 5 — review follow-up, internal evidence and certification closure

Base reviewed SHA: `8e687dfcf91ca561bb970581fd4c6c825e95ad29`. This is a candidate review record, not an OCA certificate. The 1.6J and 2.0.1 matrix rows remain **official NOT RUN** until OCTT and laboratory evidence exists. Firmware and OCPP 2.1 remain outside this correction.

### Targeted review findings

| ID | Internal correction and evidence required | External status |
| --- | --- | --- |
| R2 | Filter eligible never-sent bookings before the 40-row limit. Disposable PostgreSQL must prove 41 eligible and 81 total with 40 ambiguous predecessors, both REJECTED and UNKNOWN, with tokens revoked only for proven-unsent commands. | Internal regression only |
| R3 | Compare fresh current-epoch AVAILABLE receipt and charger timestamp with the timeout. A current-epoch 1.6J Preparing report moves the clock to that transition; out-of-order AVAILABLE cannot release an EVSE. Preserve operator review when evidence is incomplete. | Charger clock synchronization and 2.0.1 EVConnectTimeout laboratory scenario still need independent review |
| R6 | Resolve only alerts linked to the exact RemoteStart command after proven-unsent customer cancellation or verified operator no-transaction evidence. Keep ambiguous physical incidents open. | Internal regression only |
| R10 | Accept schema-valid inbound 1.6J `transactionId=-1` after missing StartTransaction confirmation, store a redacted charger event, and respond normally. Never assign it to a customer session, stop an owned session, or bill it. Outbound transaction IDs remain positive. | 1.6J Core errata §3.18/§3.54 OCTT pending |
| R11 | Do not enqueue or dispatch 1.6J TriggerMessage(BootNotification) for an already accepted commissioned charger. Natural Boot and Heartbeat remain supported. | 1.6J Core errata §3.40 OCTT pending |
| R12 | Enforce the OCPP-J 36-character message ID limit for both versions. A parseable oversized CALL receives ProtocolError; malformed envelopes and unsolicited responses close the socket. | Both protocol OCTT pending |

The reference priority is [OCA downloads and errata](https://openchargealliance.org/my-oca/ocpp/), then the pinned reference implementations recorded in `docs/OCPP-REFERENCE-COVERAGE.md`. No behavior is declared certified from local tests.

### Uncertain reservation closure

For 2.0.1, an authenticated, current-lease `ReservationStatusUpdate(Removed/Expired)` for the exact device and OCPP reservation ID, followed by an unresolved accepted/unknown ReserveNow outcome, proves the charger no longer holds that reservation. The reconciliation sweep requires no linked charging session or invoice, then expires the PENDING booking, revokes its token, appends an immutable event, and resolves only matching reservation alerts. Both report-before-reply and reply-before-report orders were exercised on disposable PostgreSQL. An uncorrelated report, an active session, or an issued invoice remains under review. OCPP 1.6J has no equivalent reservation status notification in this implementation; uncertain outcomes remain protected until an authorized physical confirmation route is approved. No timed automatic release is introduced.

The disposable PostgreSQL reservation suite passed on 17 December 2026 with 24 applied migrations: 41 eligible bookings under a 40-row sweep, 81 total with 40 ambiguous predecessors, both command error classifications, and both 2.0.1 receipt orders. Each eligible booking expired once, its token was revoked, and the exact reservation alert was resolved. Ambiguous 1.6J booking remained pending. These are synthetic internal results, not a hardware or OCTT result.

### Grace-period decision — owner approval required

The current 12:00–12:30 slot with five-minute grace and `RETAIN_FEE` can bill NO_SHOW even if the first charger `Accepted` arrives at 12:10 while the customer waited. Product policy must define the **first usable acceptance cutoff**, fee treatment after charger delay, and customer notice. No grace or fee rule changes are included in this PR correction.

### Certification closure plan by case family

| Cases | Required closure evidence | Decision or blocker |
| --- | --- | --- |
| 1.6J TC_023_2/3; 2.0.1 C_06/07 | Authoritative Blocked and Expired identity fixtures, owner scope, expiry and revocation results in authenticated simulator and OCTT. | Status mapping/policy approval; do not map every revoked ID to Blocked. |
| 1.6J TC_043_3/4/5 | Full and differential SendLocalList, version progression, failure/rollback, verified charger behavior. | Offline charging stays disabled; approved credential scope and revocation policy needed before distribution. |
| 1.6J TC_056/057/059/066/067 | TxDefaultProfile, applicable TxProfile, clear by ID and criteria, charger response and effective limit evidence. | Operator authorization and hardware capability proof required. |
| 2.0.1 B_42/44 | SetNetworkProfile schema, admission, response and reconnection evidence. | Trust and network profile changes require separate approval and isolated charger. |
| 2.0.1 N_27–32 | CustomerInformation request/notify/delete, identity ownership, tenant scope, access log and retention evidence. | Retention and disclosure policy not approved; do not expose customer data. |
| 2.0.1 C_08, C_39, C_47–49 | Cache, GroupId and Master Pass positive/negative authorization and revocation tests. | Implemented (item 6, below); C_08 and C_20 cache behaviour already covered. Laboratory fixture binding still required. |
| 2.0.1 H_01/07/17/19/20/22, R-0/R-1/R-2 | Declare supported reservation feature set in PICS; run charger and customer ownership, timeout, cancel and conflict cases. | H_19 depends on GroupId policy; do not claim all variants. |
| 2.0.1 L_01/L_04–11/L_13 and applicable 1.6J security firmware cases | Signed firmware inventory, trust chain, failure and rollback evidence. | Firmware development and hardware updates deferred; laboratory scope decision required. |
| 1.6J TC_086_CSMS; 2.0.1 TC_A_04_CSMS | Actual FQDN, chain, hostname, RSA/ECDSA TLS 1.2 suites and TLS 1.3, charger authentication, negative profiles. | ECDSA-only server certificate may fail RSA-only TLS 1.2 chargers; trust/certificate change needs approval. |

#### Intended endpoint TLS measurement

Read-only Node TLS probes on 17 December 2026 against `server1.stoshi.net:443` verified the public hostname and chain for TLS 1.2 (`ECDHE-ECDSA-AES128-GCM-SHA256`) and TLS 1.3 (`TLS_AES_256_GCM_SHA384`). The certificate subject was `server1.stoshi.net`, issuer `YE1`, expiry 3 March 2027 23:29:34 UTC. TLS 1.2 with only `ECDHE-RSA-AES128-GCM-SHA256` failed with a handshake alert; the same endpoint accepted the ECDSA-only TLS 1.2 probe. No server or trust configuration was changed. This does not establish the result of all four OCA cipher suites or authenticated WSS interoperability with a specific charger.

The local `Dockerfile.ocpp` image build reached `npm run build` and was killed with exit 137 in the local Colima VM; an exact-candidate image smoke result is therefore **not passed**. No image was published. Exact-candidate matched-load metrics are **not measured** in this follow-up; prior PR performance data must not be reused as new-SHA evidence.

### Operator UI and PICS submission evidence

The operator UI must display the version-fixed CSMS build and expose only authorized, supported fields and actions; raw OCPP frames and a generic API client are insufficient operator evidence. Capture screenshots or a recorded walkthrough of device registration, profile, configuration, reservations, command/reconciliation state, certificate inventory and audit access using synthetic data. Complete 1.6J PICS 3.0.8 and 2.0.1 PICS against actual implemented features; correct default Advanced Security/optional-feature declarations. Attach immutable image digest, API contract diff, test logs and OCTT export after execution. No operator UI screenshot or OCTT/laboratory result is asserted by this document.

## Round 6 — R3/R6/R10 follow-up evidence

The runtime changes in this follow-up are limited to `connector-start-eligibility.ts`,
`ocpp-gateway.service.ts`, and `ocpp-operations.service.ts`; the authenticated
WebSocket fixture is in `scripts/verify-ocpp-websocket.ts`. No migration, API,
payment, firmware, or production change was made.

| Finding | Correction | Regression evidence |
| --- | --- | --- |
| R3 | A current-epoch 1.6J Preparing report is selected by server receipt after command send, even when the charger clock is behind. An Available report must pass both charger-timestamp and server-receipt Preparing deadlines. The existing ACK fallback remains when Preparing is absent. | Authenticated WSS fixture changes the synthetic charger timestamp behind the CSMS receipt, checks immediate Available remains protected, then checks a later Available after the verified timeout. The same PostgreSQL eligibility predicate runs in candidate ranking and transaction-locked recheck. |
| R10 | A schema-validated 1.6J MeterValues frame with `transactionId=-1` is stored as an unattributed charger event before billing normalization. Multiple meter locations cannot be selected as a customer register. Positive transaction IDs retain strict normalization. | Authenticated WSS fixture sends two different valid meter locations with `-1`, verifies acknowledgement and no customer transaction-end event. Existing positive-ID ambiguous and decreasing-meter tests remain. |
| R6 | An UNKNOWN RemoteStart is removed from the operational counter only when its exact command alert is resolved, its session is terminal without physical start, and the closure reason proves an unsent customer cancellation or verified operator no-transaction. Other unresolved command alerts remain counted. | Disposable PostgreSQL/WSS fixture checks counter decrement and exact alert linkage for both OCPP versions. |

`npm run build`, `npm run typecheck`, `npm run lint`, and `git diff --check`
passed locally. The long local WSS suite progressed through both versions'
fresh-device QR, Start, meter, Stop, EVSE recovery and the new R3/R6 assertions,
then its separate 1.6J held-configuration fixture hit a five-second local
`CALL was not sent` timeout under Node 26. This is not a full local WSS pass;
the hosted Node 22 PostgreSQL/WSS workflow must be checked on the pushed SHA.

### Docker runtime smoke

A temporary runtime image was built from the final compiled distribution and
the same Node 22 base, production dependencies, schemas, non-root user and
healthcheck as `Dockerfile.ocpp`. It uses an isolated PostgreSQL database with
the existing 24 migrations. Image ID:
`sha256:06029dbac4865a624f6f00c0759103ff9d90e7f3eb8650833abf2bdc8e964d3e`.
Inside the isolated Docker network, `/api/v1/health/live`,
`/api/v1/health/ready`, and `/api/docs` each returned HTTP 200. The container
and disposable database were removed after the smoke. This verifies the
runtime image; the full multistage `Dockerfile.ocpp` build was not rerun.

### Final-source synthetic Start/Stop benchmark

Each burst used the final rebuilt source tree, one charging cycle per synthetic
charger, two SSE clients, 24 migrations on a fresh disposable PostgreSQL
database, and no production device or database. Runs used local Node 26 and a
two-CPU, 4 GiB Colima VM. The table separates offered requests from admitted
and complete charging lifecycles. All admitted cycles in these final runs
completed with physical simulator Start/End evidence; no unexpected HTTP 500,
pending command or UNKNOWN command remained.

| Simultaneous offers | Admitted and complete | HTTP 503 admission | Start wire p95 | Stop wire p95 |
| ---: | ---: | ---: | ---: | ---: |
| 10 | 10 | 0 | 5.328 s | 1.297 s |
| 50 | 22 | 28 | 11.297 s | 5.357 s |
| 100 | 18 | 82 | 10.651 s | 5.211 s |
| 200 | 21 | 179 | 15.869 s | 6.683 s |

The target Start/Stop p95 is **not met** under these local simultaneous bursts.
The admission controller rejected excess customer starts instead of allowing
unbounded queue growth. These results cannot establish the accepted production
workload or a 99.9% success rate; a same-region, specified workload remains a
separate performance qualification gate. No queue, pool, or architecture
change was made as part of the three requested fixes.

## HTML audit follow-up (owner-supplied PR21-Audit.html)

Source: owner-supplied `PR21-Audit.html`. Its findings were checked against the branch; its release instructions were not treated as authorization to deploy. This is internal regression evidence, not OCA certification or physical charger evidence.

### Corrections in this change

| Finding | Correction and verification |
| --- | --- |
| P1-01 | Publish reconnect ownership only after credential confirmation and epoch recheck. Both protocol socket-race tests prove a stale socket cannot receive a Stop or replace its successor. |
| P1-02 | Persist the normalized energy sample's own context; never borrow a sibling phase or signed sample's `Transaction.End`. PostgreSQL/WSS disputed-meter test proves no invoice from the mislabeled sample and one invoice after a genuine boundary. |
| P1-03 | Check every signed OCMF envelope and intermediate import register; reject invalid readings and distinct records claiming one page. Signature unit tests and authenticated WSS audit pass. Unsigned numeric billing remains independent. |
| P1-04 | Require verified remote Start and Stop capabilities at QR, admission and final dispatch. Reservation and WSS suites pass. |
| P1-05 | Faulted/Unavailable win an equal-time status tie; only a later healthy report clears the hold. Both protocol WSS tests pass. |
| P1-06 | Capture frame arrival before queuing and translate elapsed monotonic time to the database clock after lock acquisition. The pre-deadline queued status cannot release a timed-out start; a later status can. |
| P1-07 | Hold admission for idle Reset and Inoperative controls until fresh authenticated device evidence. Both protocol WSS cases pass. |
| P1-08 | Classify explicit NotSupported/NotImplemented CALLERROR as rejected, separately from uncertain wire outcomes. WSS cases pass. |
| P1-09 | Admit authenticated progress after reconnect without granting outbound readiness; permit exact retry of transient 2.0.1 Ended InternalError. Both protocol regressions pass. |
| P1-10 | Validate staged and consumed 1.6J RemoteStart charging profiles with the shipped OCPP schema. Fractional-invalid profile test passes. |
| P1-11 | Require a proven dispatched start for 2.0.1 Started without token and remoteStartId. WSS unsent and dispatched cases pass. |
| P1-12 | Reserve active credential capacity for staged keys and preserve the prior key on RebootRequired until authenticated recovery. WSS cap and rotation cases pass. |
| P1-13 | Copy `ocpp/schemas` into the runtime image. Local source build and schema validation pass; full Docker image build was killed by the local builder at the TypeScript build step (exit 137), so image execution remains unverified. |
| P2-01 | Completed disputed sessions report no unverified energy/cost total; `latestMeter` remains available. WSS test passes. |
| P2-02 | Admin and OCPP snapshots now share the same open-alert SQL, including meter and sequence alerts. Separate diagnostic-operation interpretation remains to be reviewed. |
| P2-03 | Station list uses the same three-minute charger freshness as QR; slot timezone formatters are bounded and reused. Reservation suite passes. |
| P2-06 | Precision-only meter holds expose `UNSUPPORTED_METER_PRECISION` and do not auto-invoice. Real PostgreSQL test with 100 to 100.0001 Wh passes. |
| P2-07 | 2.0.1 composite schedule preserves EVSE, schedule start and phase and rejects a mismatched EVSE. WSS cases pass. |

### Findings still open

- P2-02: A completed, inconclusive diagnostic operation can remain `UNKNOWN` in the general command count. Its historical outcome must remain visible; define the desired operational counter semantics before changing it.
- P2-04: The deployment-owned operator artifact manifest has no mandatory purpose field. Requiring one would need the existing private manifest upgraded; no production configuration was changed. Certificate-request supersession and consumption need a focused regression before tightening dispatch.
- P2-05: Signed OCMF bytes are retained in protected `charger_events` for verification and forensic replay. A tenant-scoped retention and redacted-view policy is needed before deleting or transforming those bytes.
- P2-08: CI's format and script typecheck scope is narrow. Local `npm run lint`, `npm run typecheck` and source build passed. The local npm audit could not contact the registry; hosted CI must provide dependency and complete workflow evidence.

### Test evidence

- Fresh, migrated disposable PostgreSQL: full authenticated OCPP 1.6J/2.0.1 WebSocket suite, charging evidence/invoice/wallet suite, lease suite and reservation suite passed when run serially.
- Focused unit suites: 39 tests passed. Auth, charging contract, protocol schema/adapters, OpenAPI and coverage gates passed; protocol coverage was 100% lines, 98.48% branches.
- Concurrent local integration jobs exhausted the shared test container and produced Prisma P2028 and HTTP 500; serial reruns on fresh databases passed. This is not evidence of a production failure.
- Development watcher startup failed locally with macOS `EMFILE` under Node 26. Hosted CI uses Node 22 and must be checked on the final SHA.
- No production database, VPS service, charger, branch merge, or physical charging session was modified by this audit correction.

## Certification gap round (approved items 0–5)

Scope was fixed by the owner: no new admin routes, no tables, migrations or environment variables. SetNetworkProfile and SendLocalList are service-level operator kinds (`OcppOperatorService.enqueue`); no HTTP route or automatic trigger exists. Official sources are the files in `ocpp-details` (1.6J Appendix C and Compliancy Testing Tool test cases; OCPP 2.0.1 Edition 4 Parts 5 and 6).

| Item | Change | Official reference | API / database |
|---|---|---|---|
| 0 | `tests/ocpp-unmanaged-notifications.test.ts` reads the committed `ocpp/schemas/v201` instead of the gitignored `ocpp-details` folder; the check is unchanged and not skipped. | CI run 50175881027 failure | none |
| 1 | `charging-profiles/clear` also accepts `connectorId`, `chargingProfilePurpose`, `stackLevel`; id and `all` bodies are unchanged. | 1.6J TC_067_CSMS | body schema only |
| 2 | `configuration/read` reads `OfflineThreshold`, `AuthorizeRemoteStart` and the four instance-qualified `DeviceDataCtrlr` limits (2.0.1 only); `configuration/write` writes `OfflineThreshold`. `AuthorizeRemoteStart` stays read-only, like the other authorization settings. | 2.0.1 TC_B_06, B_07, B_08, B_09 | body schema only |
| 3 | 1.6J Authorize answers `Expired` (active token past `valid_until`) or `Blocked` (`REVOKED` token) only for a token already used on that charger; everything else stays `Invalid`. 2.0.1 is unchanged because TC_C_06/C_07 accept `Invalid`. | 1.6J TC_023_2, TC_023_3; 2.0.1 TC_C_06, TC_C_07 | none |
| 4 | New operator kind `SET_NETWORK_PROFILE` (no route): URL, transport, version and Security Profile 2 are server-fixed (`chargerWssUrl`, must be `wss://`). | 2.0.1 TC_B_42, TC_B_44 | none |
| 5 | New operator kind `SEND_LOCAL_LIST` (no route): Full or Differential; only named, active, organization-issued RFID tokens with a bounded expiry (at most 365 days and not past the token's own `valid_until`) are distributed; removals are allowed. | 1.6J TC_043_3, TC_043_4, TC_043_5 (Appendix C p.40) | none |

Not done by design: multi-element SetVariables (TC_B_10, optional C-46), ConfigurationInventory (TC_B_12, optional C-17), GetTransactionStatus (optional C-16), Group-ID, Master Pass and Authorization Cache (on hold).

## Item 6: Group-ID and Master Pass (zero schema change)

No new routes, columns, migrations, environment variables or dependencies. Offline charging is not added; online start authorization is unchanged. No wallet balance check exists before a start.

- **Group-ID (TC_C_39, C09):** the value is opaque, `G` plus 35 hex characters of SHA-256 over tenant and account (`src/modules/ocpp/ocpp-group-id.ts`), type `Central`. A group is returned only when the account holds an active RFID card next to another active token, both issued by the session's tenant or unscoped. Authorize and TransactionEvent responses carry `groupIdToken`.
- **Authorization limits:** a same-account card may only stop (`StopAuthorized`) a started session of that account on that charger and tenant. The session's own online authorization must still be current. A card never starts a transaction. Other accounts, other tenants, expired, revoked and app-only tokens, and cards on another charger's session answer `Invalid`.
- **Master Pass (TC_C_47/48/49, C16):** stored in the existing `charger_capabilities` row `masterPass` (supported and verified) as `{groupIdToken, tokens:[{hash, validUntil}]}`. Tokens are SHA-256 digests with a mandatory expiry. Master tokens answer Authorize `Accepted` plus the master group and never start a session. SQL provisioning is used only in the isolated test database; production provisioning is not part of this change and no admin DTO changed.
- **Ended / MasterPass:** the master group is returned only if the presented token is a valid master token for that charger, or the session's own token follows a master Authorize on the same connection within 120 seconds. A claimed `stoppedReason` alone never earns the master group.
- **C_49 interpretation:** the official step presents the transaction's own token and expects the master group; this is met only after a verified master authorization.
- **Authorization Cache:** no duplicate implementation. TC_C_20 is in the WebSocket suite, TC_C_08 is the Accepted answer for a session token, TC_C_37/38 use the existing `CLEAR_CACHE`.
- **Evidence:** unit tests 113/113 (new `tests/ocpp-group-id.test.ts`, added to CI); OCPP WebSocket 82 PASS (three new Group-ID/Master Pass lines plus negative cases); charging 24; lease 5; reservations 22; customer HTTP 4 with the 173-route security matrix unchanged. Typecheck and lint clean. An early 1.6J step failed once under load and passed on an unchanged rerun. OCTT and physical chargers were not run.

### Corrections after hosted CI failed on c903a77

- **CI failure:** both `Backend checks` runs stopped in `verify-ocpp-websocket.ts` because an Authorize answer for the shared fixture customer carried `groupIdToken` where the test expected none.
- **Root cause:** the group lookup read `findMany(... take: 20)` without ordering. That account had 45 eligible tokens (5 RFID), so whether the session token and a card were among the 20 returned rows depended on database row order. Hosted and local runs differed. The lookup is now three exact existence checks at most, and one for an account without a card. The fixture customer really holds RFID cards, so the tests now assert its exact group.
- **Stop-only:** another token of the account was accepted by Authorize while the session was still `START_REQUESTED`. It is now accepted only for `CHARGING` or `STOP_REQUESTED`, and never in a `Started` event.
- **Certification consequence:** TC_C_39 step 2 sends the second token before the session starts and expects `Accepted`. This CSMS answers `Invalid`, so TC_C_39 is recorded as partial. The owner can choose to allow it.
- **Master Pass:** an earlier master Authorize now stops counting if the token or group leaves the charger configuration, or the connection or credential changes. Master tokens are honoured only while the connection's credential is fully authorized.
- **Several sessions:** a card is no longer refused just because its account has two stoppable sessions on one charger.
- **Online charging cost:** a session owner's own Authorize adds one indexed `charging_tokens` lookup (by `user_id`) and no Master Pass query. The same single lookup applies to accepted TransactionEvent tokens.

## Certification corrections following the two audit reports (18 December 2026)

Internal evidence only; no OCTT result, physical charger result or deployment is claimed. No API,
database schema, environment variable or dependency change.

| Item | Correction |
| --- | --- |
| 1.6J TC_019_1 | Service-level `CONFIG_READ_ALL` operator command sends `GetConfiguration.req` without keys. All key names are recorded; values only for harmless formats, never AuthorizationKey or free text. No REST route; the keyed read is unchanged. |
| 1.6J TC_023_2/3 | A refused token issued by the charger's tenant now reports Expired or Blocked even before its first use. Other tenants' tokens stay Invalid. |
| 1.6J password | Newly generated 1.6J passwords are 20 characters (20-byte key). Existing credentials, hashes and connections are not modified; a 43-character credential still connects. |
| Server-time validity | Account card and group checks, and live reauthorization on `TransactionEvent Updated`, require validity at server time. Started and Ended reconciliation keeps the charger event time. |
| Queries and constants | The presented card is read once per Authorize; `TOKEN_TYPES` replaces three repeated lists. Normal online Authorize and reauthorization stay at two queries (`tests/ocpp-authorization-queries.test.ts`). |
| Master Pass | Expired, revoked, reconfigured or disconnected authorizations are removed from memory. |
| Queue expiry rejection | The unhandled rejection came from the WebSocket fixture attaching its handler after awaiting the frame. Production callers of `sendCommand` already handle rejection. |

### TLS cipher suites on `server1.stoshi.net:443`

Read-only `openssl s_client -tls1_2` handshakes; TLS 1.0 and 1.1 were also refused.

| A00.FR.318 suite | Result |
| --- | --- |
| TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256 | Accepted |
| TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384 | Accepted |
| TLS_RSA_WITH_AES_128_GCM_SHA256 | **Failed** (handshake alert 40) |
| TLS_RSA_WITH_AES_256_GCM_SHA384 | **Failed** (handshake alert 40) |

The endpoint presents only an ECDSA certificate. **Open:** an RSA certificate is needed where TLS
terminates. Nothing on the server was changed.

### Lab fixtures and triggers

`scripts/lab-certification.ts` (run after `npm run build`) creates RFID cards and a Master Pass
configuration, and queues `SET_NETWORK_PROFILE`, `SEND_LOCAL_LIST` or `CONFIG_READ_ALL` for the
running CSMS. It refuses production, and both database URLs must name the isolated `*_verify*` or
`*_cert*` database given in `DB_VERIFY_DATABASE`.

```bash
node --import tsx scripts/lab-certification.ts fixtures <chargerId> <customerUserId>
```

```bash
node --import tsx scripts/lab-certification.ts trigger <chargerId> <adminUserId> CONFIG_READ_ALL '{}'
```

### Open items from the read-only audit of `a040327` (not changed)

- No wallet balance or unpaid-invoice check exists before charging starts; earlier wording that implied
  wallet validation was wrong. The rule needs an owner decision.
- A CALL before an accepted boot answers `ProtocolError`. The 1.6J errata recommends `SecurityError`
  (optional). The 2.0.1 `SecurityError` requirements apply after a `Pending` or `Rejected` boot reply,
  which this CSMS never sends.

## Confirmed verification findings (18 December 2026)

Internal evidence only. No new API, database schema, environment variable or dependency.

| Item | Correction |
| --- | --- |
| 1.6J StopTransaction (§4.10) | A refused stop is answered with an empty `StopTransaction.conf`, only after its evidence is stored. Session, meter and invoice state do not change. |
| 1.6J StartTransaction (§4.8) | A refused or late start is answered `Invalid` with a transaction ID no session uses. An exact replay gets the same answer. No session is created. Late-start incidents are unchanged. |
| 2.0.1 E01.FR.12 | A refused `Started` that names an idToken is answered `idTokenInfo: Invalid`. Without an idToken, and for payload faults, it remains a CALLERROR. |
| Storage failure | If the evidence cannot be stored, the reply is `InternalError` and the station retries. |
| Unknown message type | Ignored, as OCPP-J 4.1.3 requires. `MessageTypeNotSupported` is deprecated in the 2.0.1 errata (2026-02 entry). Malformed frames still close the socket. |
| Password hashing | Admin credential add and rotate, and operator rotation, hash before taking the transaction and device lock. Stored credentials are unchanged. |

**Retest on hardware before release:** a 1.6J station that used to receive a CALLERROR for a refused
start now receives `Invalid`, and may stop or de-energise the transaction according to its
`StopTransactionOnInvalidId` setting.

A refused stop that matches an active session is kept as a `REJECTED` charger event and in the log.
It raises no new reconciliation alert, as before. A 1.6J `MeterValues` that carries a refused
transaction ID is still rejected.

## Reused message IDs and the connection-timeout probe (STOSHI-TEST, 2026-12-18)

The pilot charger restarts its message IDs after every reboot. The OCPP-J 1.6 errata (2025-04, §3.1)
and OCPP 2.0.1 Part 4 require IDs to be unique across a station's connections, so this is charger
non-conformance, but new evidence was being rejected as a replay.

| Area | Behaviour now |
| --- | --- |
| Same ID, different content (`StartTransaction`, `StopTransaction`, `MeterValues`, `TransactionEvent`) | Evidence is stored under a key derived from the content. The reply carries the charger's ID. |
| Same ID, same content | Resolves to the same key: the original answer, one session, one end, one invoice accrual. |
| Same ID, another reading for an instant already recorded for that transaction | Refused as before; nothing is stored against the session. |
| `StartTransaction` resent with only a new timestamp while its session runs | `InternalError` as before; no second session. |
| `ConnectionTimeOut` / `EVConnectionTimeout` probe | Waits up to 10 s while no command is queued. Once one is queued it gives up 1 s (resumed connection) or 5 s (after boot) after it was sent. |

Unchanged: other message types still identify a replay by message ID; no schema, API or environment
change. Retest the queued transaction 4 stop on the physical charger before release.
