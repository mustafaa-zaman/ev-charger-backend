# PR #21 HTML audit follow-up

Source: owner-supplied `PR21-Audit.html`. Its findings were checked against the branch; its release instructions were not treated as authorization to deploy. This is internal regression evidence, not OCA certification or physical charger evidence.

## Corrections in this change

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

## Findings still open

- P2-02: A completed, inconclusive diagnostic operation can remain `UNKNOWN` in the general command count. Its historical outcome must remain visible; define the desired operational counter semantics before changing it.
- P2-04: The deployment-owned operator artifact manifest has no mandatory purpose field. Requiring one would need the existing private manifest upgraded; no production configuration was changed. Certificate-request supersession and consumption need a focused regression before tightening dispatch.
- P2-05: Signed OCMF bytes are retained in protected `charger_events` for verification and forensic replay. A tenant-scoped retention and redacted-view policy is needed before deleting or transforming those bytes.
- P2-08: CI's format and script typecheck scope is narrow. Local `npm run lint`, `npm run typecheck` and source build passed. The local npm audit could not contact the registry; hosted CI must provide dependency and complete workflow evidence.

## Test evidence

- Fresh, migrated disposable PostgreSQL: full authenticated OCPP 1.6J/2.0.1 WebSocket suite, charging evidence/invoice/wallet suite, lease suite and reservation suite passed when run serially.
- Focused unit suites: 39 tests passed. Auth, charging contract, protocol schema/adapters, OpenAPI and coverage gates passed; protocol coverage was 100% lines, 98.48% branches.
- Concurrent local integration jobs exhausted the shared test container and produced Prisma P2028 and HTTP 500; serial reruns on fresh databases passed. This is not evidence of a production failure.
- Development watcher startup failed locally with macOS `EMFILE` under Node 26. Hosted CI uses Node 22 and must be checked on the final SHA.
- No production database, VPS service, charger, branch merge, or physical charging session was modified by this audit correction.
