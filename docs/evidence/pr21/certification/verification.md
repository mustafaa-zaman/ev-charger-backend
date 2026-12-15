# Certification implementation verification

Application SHA `8926d18d7b46746b4978be97f1e304947fe168ec`. Both GitHub workflows completed successfully, including isolated PostGIS suites, authorization, the generated security matrix, schema coverage, authenticated WebSockets, charging evidence, leases and reservations. [Push CI](https://github.com/mustafaa-zaman/ev-charger-backend/actions/runs/49653342568) · [Pull-request CI](https://github.com/mustafaa-zaman/ev-charger-backend/actions/runs/49653354389)

The final protocol review distinguishes recognized unsupported and unknown actions according to the 1.6J JSON specification and 2.0.1 Part 4. Both WebSocket fixtures exercise that distinction. The correction applies to unhandled inbound CALLs. The benchmark sends supported actions and uses the application SHA above. [OCA OCPP downloads](https://openchargealliance.org/my-oca/ocpp/)

The changed WebSocket assertions cover registration before diagnostic admission, authoritative lease checks already used by the gateway, acknowledgement after persistence, retry after a simulated storage failure, redaction, same-connection message-ID collision, duplicate evidence after reconnect, no premature command readiness, 2.0.1 CustomData and rejecting a vendor transfer. This suite also exercises both OCPP versions through discovery, QR, physical transaction and meter simulation, Start/Stop, rejection, expiry, cancellation, reconnect and final billing. Isolated OpenSSL checks returned HTTP 200 with TLS 1.2 and 1.3 and alert 70 with TLS 1.1. Official OCTT and lab cases remain unrun. [Case matrix](csms-case-matrix.csv)

The test-induced storage failure logged a charger-scoped error with the safe message correlation ID and action `SecurityEventNotification` and returned `InternalError`. The same message subsequently returned an empty CALLRESULT and the database assertion found one processed event. A differently structured message using the same ID on the open socket returned `ProtocolError`. The isolated simulator response assertions for vendor transfers were `{ "status": "UnknownVendorId" }`. These are application regression observations. The record count, version and redacted payload were asserted directly against the disposable PostgreSQL database.

The emulated local PostgreSQL reruns intermittently returned HTTP 500 in existing customer fixtures. The sanitized trace on charger commissioning identified Prisma `P2028` after a transaction expired. A separate local WebSocket fixture logged a commit at 15.217 s against the existing 5 s timeout. Both GitHub workflows completed the same suites successfully. These local observations remain separate from the VPS burst runs, where the measured HTTP errors were 503 admission rejections.

## VPS synthetic benchmarks

Two fresh VPS loopback runs per load, Node 22.23.5 and isolated PostgreSQL 17.12/PostGIS 3.7.0. The workload splits chargers equally between 1.6J and 2.0.1. Configuration used ten database connections, five CALL slots, 150% CPU quota and a 1,400 MiB memory cap. Dispatch time runs from HTTP offer to simulator receipt of the protocol CALL. Dispatch p95 covers sent commands. Lifecycle success keeps every offered Start in the denominator, including 503s.

| Offered Start per wave | Earlier Start / Stop p95 | Final Start / Stop p95 | Start wire / offered | Stop wire / offered | Completed / offered Start | HTTP 503 / 500 |
|---:|---:|---:|---:|---:|---:|---:|
| 10 × 2 | 0.795 / 0.188 s | 0.909 / 0.199 s | 20 / 20 | 20 / 20 | 20 / 20 | 0 / 0 |
| 50 × 2 | 3.979 / 1.030 s | 3.909 / 1.032 s | 100 / 100 | 100 / 100 | 100 / 100 | 0 / 0 |
| 100 × 2 | 7.142 / 2.989 s | 7.128 / 3.141 s | 200 / 200 | 200 / 200 | 200 / 200 | 0 / 0 |
| 200 × 2 | 12.971 / 6.542 s | 12.691 / 6.274 s | 344 / 400 | 344 / 344 | 344 / 400 | 56 / 0 |

The final 200-request runs returned 30 and 26 customer-admission rejections. Customer queues peaked at 193 and 194. Protocol, lease and Stop lanes had zero rejections in these samples. One maintenance admission rejection was recorded. The driver pool reached ten connections and sampled SQL lock waiters peaked at one. Across the burst runs all 664 admitted Starts and 664 subsequently offered Stops were observed at the simulator and had acknowledged command records. All 664 test lifecycles completed. The burst suite recorded no unresolved physical sessions or commands and no HTTP 500 responses. These samples do not establish 99.9% reliability. The Start p95 exceeds two seconds from 50 concurrent requests, Stop exceeds two seconds from 100, and the 200-request offered lifecycle success is 86%. [Earlier measurements](../completion/release-verification.md)

The sustained run used 30 devices in batches of three, 1.5 seconds apart, with 30 SSE clients. All 30 sessions completed and all 30 streams reached terminal state. The streams observed 90 of 120 sent meter updates, with 1.999 s measurement-send-to-visible p95 for the observed samples. A periodic snapshot may coalesce intervening measurements. No stream ended before terminal state. Real-device behavior and field network performance remain outside these measurements.

## Worker failure isolation

| Controlled case | Observed result |
|---|---|
| First ACK held on its PostgreSQL row lock | The next charger received its CALL after 141 ms for the 1.6J-first case and 71 ms for the 2.0.1-first case. Both original ACKs persisted after unlock. |
| PostgreSQL ACK write lock timeout | With a fixture-only PostgreSQL lock timeout of 1.3 s, the next CALL arrived after 95 ms and 76 ms. Both first commands became `UNKNOWN / COMMAND_OUTCOME_UNKNOWN` with their send markers intact and exactly one reconciliation event each. |
| Worker crash with ACK persistence blocked | PostgreSQL showed both ACK updates waiting for their command row locks when the test killed the child process. After restart, two proven-unsent and two uncertain commands recovered into their respective classifications. No duplicate CALL, physical start or invoice was generated. |
| Worker crash before ACK | The existing pre-send and post-send crash fixture also passed on both protocols with no duplicate CALL. |
| Protected Stop during ordinary DB saturation | Seven occupied ordinary transactions still allowed authenticated Stops to reach the simulated 1.6J and 2.0.1 devices in 104 ms and 148 ms. Lease renewal progressed. Two sessions and two invoices completed without duplicate physical CALLs. |

The focused worker runs used application SHA `417581e1a9b9c4cd4b2ec9fb7c224742df48cebc`, with the committed focused harness from `8926d18` for ACK locking, timeout and crash. The final application change between these SHAs corrects three standard 2.0.1 security-event type spellings. The worker and dispatch code are identical. The first held-ACK fixture invocation exited on its configuration assertion because it expected two CALL slots. The repeated run used the required two slots and passed. A PostgreSQL driver concurrent-query deprecation warning was observed during the protected Stop scenario and in local fixture suites. No additional worker rewrite was introduced.

Sanitized aggregate and per-trial evidence SHA-256 `3083cb586d82104bae4aec3372f3a60fae3f08469adc34a2018cd201bdf8048a`. [Staging results](staging-results.json.gz)
