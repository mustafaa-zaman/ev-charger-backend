# PR #21 R3/R6/R10 follow-up evidence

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

## Docker runtime smoke

A temporary runtime image was built from the final compiled distribution and
the same Node 22 base, production dependencies, schemas, non-root user and
healthcheck as `Dockerfile.ocpp`. It uses an isolated PostgreSQL database with
the existing 24 migrations. Image ID:
`sha256:06029dbac4865a624f6f00c0759103ff9d90e7f3eb8650833abf2bdc8e964d3e`.
Inside the isolated Docker network, `/api/v1/health/live`,
`/api/v1/health/ready`, and `/api/docs` each returned HTTP 200. The container
and disposable database were removed after the smoke. This verifies the
runtime image; the full multistage `Dockerfile.ocpp` build was not rerun.

## Final-source synthetic Start/Stop benchmark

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
