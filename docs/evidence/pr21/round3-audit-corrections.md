# PR #21 audit corrections (17 December 2026)

These checks use synthetic local PostgreSQL and authenticated WebSocket fixtures. They are not production charger observations or official OCTT verdicts.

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
