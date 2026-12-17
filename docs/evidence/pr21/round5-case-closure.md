# PR #21 review follow-up — internal evidence and certification closure

Base reviewed SHA: `8e687dfcf91ca561bb970581fd4c6c825e95ad29`. This is a candidate review record, not an OCA certificate. The 1.6J and 2.0.1 matrix rows remain **official NOT RUN** until OCTT and laboratory evidence exists. Firmware and OCPP 2.1 remain outside this correction.

## Targeted review findings

| ID | Internal correction and evidence required | External status |
| --- | --- | --- |
| R2 | Filter eligible never-sent bookings before the 40-row limit. Disposable PostgreSQL must prove 41 eligible and 81 total with 40 ambiguous predecessors, both REJECTED and UNKNOWN, with tokens revoked only for proven-unsent commands. | Internal regression only |
| R3 | Compare fresh current-epoch AVAILABLE receipt and charger timestamp with the timeout. A current-epoch 1.6J Preparing report moves the clock to that transition; out-of-order AVAILABLE cannot release an EVSE. Preserve operator review when evidence is incomplete. | Charger clock synchronization and 2.0.1 EVConnectTimeout laboratory scenario still need independent review |
| R6 | Resolve only alerts linked to the exact RemoteStart command after proven-unsent customer cancellation or verified operator no-transaction evidence. Keep ambiguous physical incidents open. | Internal regression only |
| R10 | Accept schema-valid inbound 1.6J `transactionId=-1` after missing StartTransaction confirmation, store a redacted charger event, and respond normally. Never assign it to a customer session, stop an owned session, or bill it. Outbound transaction IDs remain positive. | 1.6J Core errata §3.18/§3.54 OCTT pending |
| R11 | Do not enqueue or dispatch 1.6J TriggerMessage(BootNotification) for an already accepted commissioned charger. Natural Boot and Heartbeat remain supported. | 1.6J Core errata §3.40 OCTT pending |
| R12 | Enforce the OCPP-J 36-character message ID limit for both versions. A parseable oversized CALL receives ProtocolError; malformed envelopes and unsolicited responses close the socket. | Both protocol OCTT pending |

The reference priority is [OCA downloads and errata](https://openchargealliance.org/my-oca/ocpp/), then the pinned reference implementations recorded in `docs/OCPP-REFERENCE-COVERAGE.md`. No behavior is declared certified from local tests.

## Uncertain reservation closure

For 2.0.1, an authenticated, current-lease `ReservationStatusUpdate(Removed/Expired)` for the exact device and OCPP reservation ID, followed by an unresolved accepted/unknown ReserveNow outcome, proves the charger no longer holds that reservation. The reconciliation sweep requires no linked charging session or invoice, then expires the PENDING booking, revokes its token, appends an immutable event, and resolves only matching reservation alerts. Both report-before-reply and reply-before-report orders were exercised on disposable PostgreSQL. An uncorrelated report, an active session, or an issued invoice remains under review. OCPP 1.6J has no equivalent reservation status notification in this implementation; uncertain outcomes remain protected until an authorized physical confirmation route is approved. No timed automatic release is introduced.

The disposable PostgreSQL reservation suite passed on 17 December 2026 with 24 applied migrations: 41 eligible bookings under a 40-row sweep, 81 total with 40 ambiguous predecessors, both command error classifications, and both 2.0.1 receipt orders. Each eligible booking expired once, its token was revoked, and the exact reservation alert was resolved. Ambiguous 1.6J booking remained pending. These are synthetic internal results, not a hardware or OCTT result.

## Grace-period decision — owner approval required

The current 12:00–12:30 slot with five-minute grace and `RETAIN_FEE` can bill NO_SHOW even if the first charger `Accepted` arrives at 12:10 while the customer waited. Product policy must define the **first usable acceptance cutoff**, fee treatment after charger delay, and customer notice. No grace or fee rule changes are included in this PR correction.

## Certification closure plan by case family

| Cases | Required closure evidence | Decision or blocker |
| --- | --- | --- |
| 1.6J TC_023_2/3; 2.0.1 C_06/07 | Authoritative Blocked and Expired identity fixtures, owner scope, expiry and revocation results in authenticated simulator and OCTT. | Status mapping/policy approval; do not map every revoked ID to Blocked. |
| 1.6J TC_043_3/4/5 | Full and differential SendLocalList, version progression, failure/rollback, verified charger behavior. | Offline charging stays disabled; approved credential scope and revocation policy needed before distribution. |
| 1.6J TC_056/057/059/066/067 | TxDefaultProfile, applicable TxProfile, clear by ID and criteria, charger response and effective limit evidence. | Operator authorization and hardware capability proof required. |
| 2.0.1 B_42/44 | SetNetworkProfile schema, admission, response and reconnection evidence. | Trust and network profile changes require separate approval and isolated charger. |
| 2.0.1 N_27–32 | CustomerInformation request/notify/delete, identity ownership, tenant scope, access log and retention evidence. | Retention and disclosure policy not approved; do not expose customer data. |
| 2.0.1 C_08, C_39, C_47–49 | Cache, GroupId and Master Pass positive/negative authorization and revocation tests. | GroupId/Master Pass disabled; owner policy and laboratory applicability decision required. |
| 2.0.1 H_01/07/17/19/20/22, R-0/R-1/R-2 | Declare supported reservation feature set in PICS; run charger and customer ownership, timeout, cancel and conflict cases. | H_19 depends on GroupId policy; do not claim all variants. |
| 2.0.1 L_01/L_04–11/L_13 and applicable 1.6J security firmware cases | Signed firmware inventory, trust chain, failure and rollback evidence. | Firmware development and hardware updates deferred; laboratory scope decision required. |
| 1.6J TC_086_CSMS; 2.0.1 TC_A_04_CSMS | Actual FQDN, chain, hostname, RSA/ECDSA TLS 1.2 suites and TLS 1.3, charger authentication, negative profiles. | ECDSA-only server certificate may fail RSA-only TLS 1.2 chargers; trust/certificate change needs approval. |

### Intended endpoint TLS measurement

Read-only Node TLS probes on 17 December 2026 against `server1.stoshi.net:443` verified the public hostname and chain for TLS 1.2 (`ECDHE-ECDSA-AES128-GCM-SHA256`) and TLS 1.3 (`TLS_AES_256_GCM_SHA384`). The certificate subject was `server1.stoshi.net`, issuer `YE1`, expiry 3 March 2027 23:29:34 UTC. TLS 1.2 with only `ECDHE-RSA-AES128-GCM-SHA256` failed with a handshake alert; the same endpoint accepted the ECDSA-only TLS 1.2 probe. No server or trust configuration was changed. This does not establish the result of all four OCA cipher suites or authenticated WSS interoperability with a specific charger.

The local `Dockerfile.ocpp` image build reached `npm run build` and was killed with exit 137 in the local Colima VM; an exact-candidate image smoke result is therefore **not passed**. No image was published. Exact-candidate matched-load metrics are **not measured** in this follow-up; prior PR performance data must not be reused as new-SHA evidence.

## Operator UI and PICS submission evidence

The operator UI must display the version-fixed CSMS build and expose only authorized, supported fields and actions; raw OCPP frames and a generic API client are insufficient operator evidence. Capture screenshots or a recorded walkthrough of device registration, profile, configuration, reservations, command/reconciliation state, certificate inventory and audit access using synthetic data. Complete 1.6J PICS 3.0.8 and 2.0.1 PICS against actual implemented features; correct default Advanced Security/optional-feature declarations. Attach immutable image digest, API contract diff, test logs and OCTT export after execution. No operator UI screenshot or OCTT/laboratory result is asserted by this document.
