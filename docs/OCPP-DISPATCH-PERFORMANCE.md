# OCPP Start and Stop dispatch performance

## Scope and baseline

Baseline commit `f8941b581f568168d39b2a14938e512353e97f7d` was both GitHub main and the production release when this investigation began. Physical test, incident and replay evidence is recorded in [issue #20](https://github.com/mustafaa-zaman/ev-charger-backend/issues/20).

| Physical test metric | Start | Stop |
|---|---:|---:|
| Request to recorded queue event | 3.123 s | 0.236 s |
| Queue event to persisted dispatch marker | 8.866 s | 5.387 s |
| Request to logged socket send | 12.149 s | 5.739 s |
| Request to persisted ACK marker | 14.947 s | 9.557 s |

The Stop timestamp starts after the API has checked ownership and capability. The Start timestamp starts before transaction admission. The benchmark measures both from Fastify request submission so the two commands have the same boundary. The earlier read-only replay reported approximately 8.73 s Start and 5.50 s Stop from scan to mock send, falling to 7.10 s and 4.04 s with only RLS batching. Those runs used read proxies for writes and locks. Production VPS-to-Neon warm simple-query round trips were 76–78 ms, with one sampled new connection taking about 0.51 s. The Neon endpoint was direct in AWS us-east-1. A provider-verified physical VPS region was unavailable. There is no retained per-query server timing, pool wait or lock trace for the physical-test window.

The existing Neon branch `perf-start-stop-20261215` reports `parent-data` initialization. Test writes in this work use a disposable local PostGIS database created with all 24 existing migrations and synthetic users, devices, tariffs and sessions.

## Reference findings

- CitrineOS's pinned sender validates protocol payloads, generates or reuses a correlation ID, addresses connections with a tenant-aware identifier, and delegates onto a message sender. Its separate cache is connection metadata. STOSHI retains a local socket registry and authoritative per-command database admission. [CitrineOS source](https://github.com/citrineos/citrineos-core/blob/4fd7599b91c2fb6e6065e7c9b94be69880cced27/packages/base/src/interfaces/handlers/ocpp-sender.ts)
- Mobility House keeps a persistent WebSocket, serializes CALLs with a per-charge-point async lock, correlates responses by message ID and bounds response waits. SteVe prepares and validates commands, resolves charge-point communication tasks and delegates asynchronous execution and result callbacks. These transport patterns fit the existing router. [Mobility House source](https://github.com/mobilityhouse/ocpp/blob/master/ocpp/charge_point.py) · [SteVe source](https://github.com/steve-community/steve/blob/master/src/main/java/de/rwth/idsg/steve/service/ChargePointServiceClient.java)
- AMPECO documents transition from a remote request to an active session webhook. Monta documents driver and operator remote actions alongside OCPP state and session webhooks. Driivz documents remote operations and security, Autel publishes its cloud CSMS, and ChargePoint provides cloud and device documentation. Statiq, Tata Power EZ Charge and ChargeZone publish driver or fleet controls. These public materials do not disclose comparable internal dispatch latency or locking designs. [AMPECO](https://developers.ampeco.com/docs/start-a-charging-session) · [Monta](https://monta.com/help/en_US/monta-hub-charge-points-remote-operations-monitoring/charge-point-remote-actions) · [Driivz](https://driivz.com/solutions/charge-point-operators/) · [Autel](https://store.autelenergy.com/products/autel-charge-cloud) · [ChargePoint](https://docs.chargepoint.com/ref-docs-sec/content/pdfs/pdfs.htm) · [Statiq](https://www.statiq.in/global) · [Tata Power](https://www.tatapower.com/ezcharge) · [ChargeZone](https://www.chargezone.co.in/guide-and-instructions)
- EVtivity reports 2,000 simulated stations, approximately 400 charging sessions and a 200-request burst, with clients, Fargate, Aurora and Valkey all in us-east-1. Its steady-state remote-start receipt p50/p95/p99 was 8.9/16.1/37.1 ms. Burst receipt was 734/1,183/1,197 ms. Burst physical-start-event acknowledgement by its simulator was 1,488/2,621/2,754 ms. These are vendor-published simulation measurements with a different workload and protocol mix. [EVtivity benchmark](https://www.evtivity.com/blog/evtivity-csms-benchmark/)
- OCA's September 2026 Security Operations Guide v2 supplements OCPP security with operating guidance. The OCA certification PDFs report average OCPP response and Authorize timings respectively of 100/110 ms for CitrineOS, 210/640 ms for Driivz and 140/130 ms for Autel. The certificates measure protocol responses under laboratory conditions. [OCA guide](https://openchargealliance.org/ocpp-info-whitepapers/security-operations-guide/) · [CitrineOS certificate](https://openchargealliance.org/wp-content/uploads/2025/01/Certificate_OCA.0201.0053.CSMS_S44.pdf) · [Driivz certificate](https://openchargealliance.org/wp-content/uploads/2023/12/Certificate_OCA.0201.0001.CSMS_Driivz-Ltd.pdf) · [Autel certificate](https://openchargealliance.org/wp-content/uploads/2025/07/Certificate_OCA.0201.0102.CSMS_Autel.pdf)

## Options and selected changes

| Option | Decision and tradeoff |
|---|---|
| RLS batching, consolidated reads, transaction consolidation | Implemented. Preserves transaction-local parameterization and reduces network turns. SQL and Prisma selectors share their existing security boundary. |
| After-commit local wake | Implemented as a coalesced hint. Existing 1 s worker scans still recover committed commands across missed hints and restarts. Per-device serialization and global capacity still apply. |
| PostgreSQL LISTEN/NOTIFY | Consider for independently running instances after measuring cross-process delay. Requires a direct session-bound listening connection, reconnect/backfill and an unchanged durable scan. Notifications are transactional and are advisory. [PostgreSQL 17 NOTIFY](https://www.postgresql.org/docs/17/sql-notify.html) · [Neon pooling](https://neon.com/docs/connect/connection-pooling) |
| Socket registry, Redis/Valkey, BullMQ, RabbitMQ | Existing socket registry retained. An external cache or broker would create another availability and tenant-routing boundary. The measured serial database path should be addressed before introducing a broker at this scale. |
| Geography and pooling | Warm RTT is a material part of each sequential stage. Validate same-region application placement against the existing direct connection before requesting a production move. Pool tuning should follow measured wait and saturation. |
| Index and query-plan changes | Existing pending-command, active-session and reservation predicates remain. Current physical traces do not identify server query execution as the dominant delay. Add indexes only after workload and plan evidence. |

### Security boundaries

- Customer Start still checks station access, closures, capability, EVSE availability, reservations and vehicle compatibility. The service retains the device lifecycle lock and connector row lock and commits token, authorization, immutable tariff snapshot, session, command and outbox together.
- The worker reads and locks a command once for the claim and still records `SENDING` before handing it to the serialized router. Wallet or deferred-billing prerequisites in claim remain. The local wake contains no command data and grants no authority.
- The serialized Start boundary verifies current socket/epoch, credential, organization/station, matching session/connector, reservation, token, authorization, connector status and controller evidence. It fences the lease and uses locks within the final transaction. Expiry checks use current database time in the guarded dispatch marker.
- Stop retains the exact unresolved physical transaction, command identity, organization/device/session correlation and current lease and recovery credential checks in its final fence. Skipping earlier duplicate reads leaves safe recovery Stop semantics intact. There is no transaction held while awaiting the charge point.
- Socket replacement, command expiry, cancellation and eventual physical evidence follow the existing safety path. Uncertain wire outcomes remain subject to reconciliation. OCPP Accepted is distinct from physical transaction evidence.
- RLS contexts remain transaction-local for tenant, platform and anonymous paths. The existing Super Admin authorization query still runs before platform actions. No stored positive authorization cache, new dependency or schema change is required.

### Changed files

| File | Purpose |
|---|---|
| `src/database/prisma.service.ts` | Set three RLS values in one parameterized statement. |
| `src/modules/charging/billing-settings.ts` | Join existing organization/platform settings in one read. Preserve Decimal values and null, zero and false inheritance semantics. |
| `ocpp-customer-start.service.ts` | Consolidate locked connector and site admission reads, then notify after commit. |
| `ocpp-customer-stop.service.ts` | Notify after the existing owned Stop transaction commits. |
| `ocpp-command-worker.service.ts`, `ocpp-operations.service.ts` | Coalesce hints, preserve restart polling and report oldest pending charging command age, event-loop p99, CPU and RSS in worker logs. |
| `ocpp-command-outbox.service.ts` | Combine readiness row fetch with row lock and carry claim-commit timing into the router. |
| `ocpp-gateway.service.ts`, `ocpp-device.repository.ts` | Route the physical command through the final credential and ownership fence while keeping generic and reservation checks. |
| `ocpp-command-router.ts` | Log claim-to-send elapsed time alongside the existing ids and request-to-send time. |
| `scripts/verify-rls-context.ts`, `scripts/verify-ocpp-websocket.ts`, `tests/pending-start-timeout.test.ts` | Cover pooled RLS isolation, last-boundary suspension/revocation in both protocols, and coalescing while scans are busy. |
| `scripts/verify-charging-evidence.ts`, `scripts/verify-reservations.ts` | Adapt the disabled-worker fixture to the post-commit hint method. Existing assertions stay in place. |
| `scripts/benchmark-ocpp-dispatch.ts` | Run the same Fastify authorization, durable worker and actual WebSocket pipeline on disposable data. |

## Benchmark reproduction

Build each revision with Node 22. Apply the existing migrations to fresh disposable PostGIS databases. Use synthetic data and keep `DATABASE_URL` and `MIGRATION_DATABASE_URL` on loopback. Run the same benchmark script against each build. Example with three cycles and two chargers, one for each supported protocol.

```sh
DB_VERIFY_DATABASE=ev_charger_ocpp_verify_latency PERF_CHARGERS=2 PERF_CYCLES=3 node --import tsx scripts/benchmark-ocpp-dispatch.ts
```

`PERF_ONE_WAY_DB_DELAY_MS=38` injects 76 ms of client delay per runtime SQL result in the isolated benchmark. It models sequential database latency, with real committed rows and locks. It does not model the full Neon network, pooler, database CPU or provider failover. Fastify requests enter the real guard and controller pipeline using in-process HTTP injection. OCPP uses actual loopback WebSockets with synthetic credentials. A Mac-to-Colima VM clock offset was compensated in local integration runs. Duration measurements use the monotonic clock.

| Initial loopback comparison, 6 complete sessions per revision | Baseline p50 / p95 / p99 / max | Candidate p50 / p95 / p99 / max |
|---|---:|---:|
| Start request to charge-point frame | 1470 / 1644 / 1644 / 1644 ms | 393 / 648 / 648 / 648 ms |
| Stop request to charge-point frame | 403 / 544 / 544 / 544 ms | 130 / 143 / 143 / 143 ms |
| Start HTTP duration | 383 / 493 / 493 / 493 ms | 278 / 336 / 336 / 336 ms |
| Stop HTTP duration | 60 / 97 / 97 / 97 ms | 38 / 49 / 49 / 49 ms |
| Physical end acknowledged to invoice observed | 3019 / 3436 / 3436 / 3436 ms | 4020 / 4299 / 4299 / 4299 ms |

Both runs completed every session and had zero UNKNOWN commands. The six samples make p95 and p99 equal to the maximum. The invoice remains on existing maintenance and its small-sample result is sensitive to scan phase.

### Latency sensitivity and admission limits

These controlled samples measure command receipt at the simulator after real transactional admission and dispatch. Percentiles in a failed run include only completed lifecycles.

| Same isolated PostGIS setup | Baseline completion | Candidate completion | Baseline Start / Stop p95 | Candidate Start / Stop p95 |
|---|---:|---:|---:|---:|
| Add 10 ms per runtime SQL round trip | 6/6 | 6/6 | 3.173 / 2.341 s | 1.700 / 0.858 s |
| Add 76 ms per runtime SQL round trip | 4/6 | 2/6 | 13.598 / 9.194 s | 8.844 / 3.310 s |

The 76 ms candidate diagnostic repeat recorded `P2028` transaction acquisition failures and closed sockets. Loopback bursts at 10, 50, 100 and 200 chargers recorded 0/10, 0/50, 19/100 and 15/200 completed lifecycles in the first stress runs on the shared disposable host. Sanitized failures included `P2028` transaction acquisition and expiry. These stress runs establish a capacity issue for the test configuration. They do not quantify production capacity. Successful low-delay samples alone cannot demonstrate the 99.9% success criterion or production tail latency.

Operational acceptance remains **NO-GO**. Verify the production-equivalent connection path in staged infrastructure, measure checkout pressure separately from PostgreSQL lock waits, and perform repeatable burst, recovery and supervised hardware trials before considering production rollout.

## Approval and rollback

The candidate adds no dedicated infrastructure, schema changes or production dependencies. Prioritize a same-region staging measurement and the defined load and failure gates before production approval. Preserve both release artifacts and record the current SHA before the production cutover. Require zero active charging sessions and zero pending or sending commands. Use the existing systemd release selector, verify worker startup, HTTPS readiness, both protocol paths with supervised hardware, and watch dispatch, command errors, lease continuity and invoice reconciliation. If a gate fails, select and restart the preserved release with the same configuration, then verify readiness and command backlog. The authoritative queue remains PostgreSQL across either release.

## Review repeat and scheduling changes

The reviewed Round 1 revision was `8b4a5d0497da52cd9b757a691222f4747b217241`. Its last repeat used real disposable PostgreSQL transactions, authenticated loopback WebSockets and synthetic fixtures. The successful-lifecycle subset alone supplies percentiles in this historical table. The first 200-request baseline aborted during socket setup. The row below uses the fresh retry.

| Workload | Baseline lifecycles | Round 1 lifecycles | Baseline Start / Stop p95 | Round 1 Start / Stop p95 |
|---|---:|---:|---:|---:|
| +10 ms SQL round-trip model | 6/6 | 6/6 | 3.173 / 2.341 s | 1.719 / 1.477 s |
| +76 ms SQL round-trip model | 4/6 | 6/6 | 13.598 / 9.194 s | 7.073 / 3.330 s |
| 10 simultaneous | 10/10 | 10/10 | 5.790 / 2.565 s | 5.816 / 2.677 s |
| 50 simultaneous | 13/50 | 18/50 | 8.206 / 3.387 s | 9.471 / 4.340 s |
| 100 simultaneous | 13/100 | 14/100 | 8.585 / 3.973 s | 8.879 / 4.691 s |
| 200 simultaneous | 15/200 | 18/200 | 11.617 / 7.012 s | 11.577 / 6.081 s |

Round 1 reached 296 waiting checkouts and a checkout p99 of 2.439 s at 200 requests. The same low-load WAN model had checkout p99 of 2 ms, a Start HTTP p95 of 3.310 s and a durable queue-to-marker p95 of 3.897 s. Slow serial database turns and pool saturation occurred under different workloads.

### Selected changes and equivalence review

| Baseline behavior | Current behavior and preserved boundary | Verification evidence |
|---|---|---|
| Three transaction-local context setters per RLS boundary | One parameterized statement sets the same three values with transaction-local scope. Separate customer, anonymous and verified platform roles are retained. | Pooled RLS reuse and normal authorization integration fixtures. |
| Start fetched connector, EVSE, station and organization settings across multiple reads | Joined reads keep the connector lock, scope joins by organization and use the existing eligibility, capability, reservation, vehicle and tariff requirements. Settings preserve Decimal, null inheritance and zero/false overrides. | Customer, reservation, charging evidence and billing fixtures. |
| Queue scan used four in-flight charger slots and relied on the periodic scan to refill them | `OCPP_MAX_CONCURRENT_CHARGERS` defaults to five total slots, with four available for ordinary work and one reserved for an eligible Stop. Fresh Stops get priority and work past two seconds is ordered by age. A completed durable dispatch wakes the coalesced scanner. Empty or failed claims fall back to the one-second scan. | Bounded-capacity, unanswered-CALL and wake tests. PostgreSQL remains authoritative and an ACK never becomes physical evidence. |
| All transaction types competed at the same Prisma checkout boundary | `DATABASE_POOL_MAX` still defaults to ten. Seven classes each retain one connection permit and share spare permits in FIFO order. Admission waits are capped before Prisma checkout. HTTP overload uses the existing 503 envelope. The currently fenced transaction and persisted command deadlines remain authoritative. | Capacity regression asserts charging, protocol, lease, maintenance and SSE permits remain available during a blocked customer workload. |
| Separate credential and lease transactions for the periodic check and each inbound message | One checkout executes the same current credential/recovery checks and then renews only the unexpired current epoch. A socket check already underway covers a coincident periodic tick. No positive credential decision is reused across frames. | Both-protocol WebSocket tests and the lease replacement and expiry tests. |
| Start final validation acquired authorization and reservation shares separately | Device advisory lock, current lease and scoped session fence precede reservation and token/auth locks. The reservation writer and final Start use reservation-before-token ordering. Deadline and immutable prior state predicates still gate the dispatch marker. Stop retains the exact physical-transaction fence and recovery credential checks. | Both protocols exercise final suspension, revocation, token expiry, connector fault and a concurrent booking cancellation. |
| Listing with pending Start progress held a customer checkout while opening a platform transaction | The customer query commits before separately reading owner-scoped command progress. | Charging session list and ownership fixtures. |
| SSE loaded full snapshots during ownership checks and initialization, then used four meter queries per poll | A narrow owner-scoped RLS lookup gates stream opening. Each poll, including the first, authenticates before fetching current evidence. The four independently ordered meter lookups run in one RLS statement while retaining units, phase selection, timestamps, tariff arithmetic and the legacy energy register. | Existing SSE authorization, revocation, private-session metrics, phase handling and latest-meter contract tests. |

Bounded demand admission prevents one application class from filling all pool slots. It may reject requests before they create durable work. Report HTTP status, admitted Start and Stop counts, observed wire frames, completed lifecycles, pending command states, incomplete physical sessions and Prisma errors separately. A 503 admission shed is an availability failure when calculating customer request success.

An intermediate shared-admission run completed all ten requested lifecycles. Start and Stop frame p95 were 7.347 s and 3.712 s, and checkout p99 was 9 ms. At 50 requests, 14 Starts were admitted, 13 Start and 13 Stop frames were observed, and 13 lifecycles completed. The run returned 36 HTTP 503 responses and zero HTTP 500 responses. One queued Start expired before send and remained `START_REQUESTED` in that snapshot. Checkout p99 was 3 ms. The initial 100 and 200 setup runs closed a simulator socket before recording burst aggregates. These measurements are development diagnostics, with a shared Mac VM and an intermediate code revision. They do not meet the performance gates.

An unauthenticated `iad1` probe measured 12 connections to each fresh synthetic Neon endpoint. Direct and pooled TCP p50 were 3.7 and 3.8 ms. PostgreSQL SSL negotiation p50 was 1.1 ms for both. TLS elapsed p50 was 15.8 and 14.2 ms. These numbers exclude SQL and transaction execution. From the Mac, authenticated synthetic Neon warm SQL p50 was 221 ms direct and 212 ms pooled, and the three-statement transaction p50 was 673 ms and 643 ms. Neither Mac run admitted either of its two starts, returning four HTTP 500 responses in total across the two modes. These were WAN diagnostics. They cannot establish a same-region or VPS-local performance result.

### Further source cross-checks

- CitrineOS routes chargers owned by a given router instance through header bindings on its instance queue. Separate module queues and smaller stale catch-up prefetch keep stale work from competing directly with fresh calls. STOSHI retains PostgreSQL and uses local ownership, bounded work and deadline filtering. [Router receiver](https://github.com/citrineos/citrineos-core/blob/4fd7599b91c2fb6e6065e7c9b94be69880cced27/packages/ocpp/src/transport/queue/rabbit-mq/router-receiver.ts) · [Module receiver](https://github.com/citrineos/citrineos-core/blob/4fd7599b91c2fb6e6065e7c9b94be69880cced27/packages/ocpp/src/transport/queue/rabbit-mq/module-receiver.ts)
- SteVe isolates incoming, outgoing and outgoing-call executor channels with bounded queues. Its executor threads and CitrineOS broker prefetch measure different resources from STOSHI's in-flight CALLs. Mobility House and `ocpp-rpc` serialize CALLs per connection and correlate responses at the transport layer. [SteVe messaging](https://github.com/steve-community/steve/blob/f3eeda39e05e9bc9b527adfb1a374df6c9408615/src/main/java/de/rwth/idsg/steve/config/MessagingConfiguration.java) · [Mobility House](https://github.com/mobilityhouse/ocpp/blob/b141ce5e6ab8cac949f2304238d29805ed110e87/ocpp/charge_point.py) · [ocpp-rpc client](https://github.com/mikuso/ocpp-rpc/blob/9a8ef4a5e85e39b5def30588ab0b8c7ff04aef7f/lib/client.js) · [ocpp-rpc upgrade](https://github.com/mikuso/ocpp-rpc/blob/9a8ef4a5e85e39b5def30588ab0b8c7ff04aef7f/lib/server.js)
- OpenCPO separates its 2.0.1 connection handler, 1.6 metering/session handler and Redis Streams event bus. Its event bus supports consumer groups for downstream work. STOSHI preserves its durable financial outbox and keeps the credential and transaction checks in PostgreSQL. [OpenCPO gateway](https://github.com/opencpo/opencpo-core/blob/main/ocpp201/server.py) · [OpenCPO transaction handler](https://github.com/opencpo/opencpo-core/blob/main/ocpp16/handler.py) · [OpenCPO event bus](https://github.com/opencpo/opencpo-core/blob/main/events/bus.py)
- Valkey Pub/Sub messages can be lost during subscriber disconnection. BullMQ can requeue stalled jobs. Neither changes the time spent in STOSHI's own database transactions, and a potentially sent physical command needs existing reconciliation before any new authorization. Current evidence supports local admission and scheduling improvements with the durable PostgreSQL queue. [Valkey delivery semantics](https://valkey.io/topics/pubsub/) · [BullMQ stalled jobs](https://docs.bullmq.io/guide/workers/stalled-jobs)

### Reproduction and qualification

The benchmark reports per-protocol wire dispatch and lifecycle completion separately. An isolated low-load repetition can use `PERF_BATCH_SIZE=4 PERF_BATCH_GAP_MS=2000 PERF_EXTRA_METER_UPDATES=3 PERF_METER_INTERVAL_MS=3000 PERF_SSE_CLIENTS=4`. Set `PERF_CHARGERS` to the burst size for unpaced runs. `PERF_CRASH_TEST=1 PERF_CHARGERS=4` starts a private test backend, observes two Start commands each with and without actual transmission, and restarts the process after a forced exit. That experiment requires a fresh, loopback database.

The December 15 hardware session had one acknowledged Start and Stop, an ordered pending/start/stop/completion lifecycle, an energy register increasing from 428 Wh to 458 Wh, 0.030 kWh finalized usage and one issued invoice. The `PERF_PHYSICAL_TRACE=1` fixture uses those register values with synthetic timestamps and identities, checks the persisted transition order and exact energy, and requires one invoice. The 2.0.1 case reproduces the corresponding transaction evidence sequence in its own protocol. Only the original 1.6J trace came from hardware.

Internal evidence covers Security Profile 2 WSS with Basic credentials, Boot, Heartbeat, Authorize, StatusNotification, version-specific Start and Stop, transaction evidence, meters, command timeout correlation and transport recovery. The router also validates registered schema payloads. Schema files alone do not establish application handling of firmware updates, certificate lifecycle, smart charging or device-model monitoring. A lab submission still requires the applicable profile PICS, OCTT evidence and designated independent laboratory. Production rollout remains gated on representative staging performance, regression review and owner approval. Physical interoperability after this change retains residual risk because further hardware tests are unavailable. [OCA certification procedure](https://openchargealliance.org/wp-content/uploads/2026/03/01.-Certification-Procedure-v361_final.pdf) · [OCA Security Operations Guide](https://openchargealliance.org/ocpp-info-whitepapers/security-operations-guide/)

Format selected files with `npm run format -- <paths>` and verify them with `npm run format:check -- <paths>`. CI checks the formatting configuration and database admission module. Generated Prisma files, original OCPP schemas and migration files remain excluded. Prettier is pinned as a development dependency, and no new production dependency is introduced.

## Actual VPS-local PostgreSQL comparison

The isolated test instance ran PostgreSQL 17.12 and PostGIS 3.7.0 on `127.0.0.1:55462`. The VPS snapshot showed four vCPUs, 5.0 GiB available RAM, 104 GiB free disk and zero swap use before staging. The benchmark and database units had explicit CPU and memory limits. During a small trace the observed I/O sample showed 0.22 ms mean write wait and 0.2–0.3% disk utilization. Production retained its original process and zero restarts. Both releases ran against fresh synthetic databases on the same native VPS PostgreSQL instance. In-process Fastify injection included the real guard and controller pipeline. OCPP used real loopback WebSockets. No production device or data was used by the simulator.

Production and the synthetic template matched all 24 existing migration checksums, with ordered digest `816f57245bb257a8cdfa9fc57a0eb9b2`. Both catalogs reported 74 public tables, 50 with RLS enabled, and none with FORCE RLS. The existing PostgreSQL versions matched at 17.12. Production PostGIS was 3.5.7, so extension compatibility and data restoration remain separate production migration checks. Staged owner, migration and runtime roles were separate. All three had neither superuser nor BYPASSRLS. The warmed loopback SQL probe rounded to under 1 ms at p95 and the three-statement transaction was 1 ms p95.

The baseline is `f8941b581f568168d39b2a14938e512353e97f7d`. The main candidate comparison used `ed2b52afb82b505b51a912da1dd890b83bcfb130`, before the follow-up first-poll SSE and crash reconciliation corrections. Dispatch percentiles include observed WebSocket frames. Lifecycle counts additionally require physical simulator evidence and one issued invoice.

| Workload | Baseline Start frames / offered | Candidate Start frames / offered | Baseline → candidate complete | Baseline → candidate Start p95 | Baseline → candidate Stop p95 |
|---|---:|---:|---:|---:|---:|
| Two-charger physical trace, 3 cycles | 6/6 | 6/6 | 6 → 6 | 0.854 → 0.216 s | 0.782 → 0.050 s |
| 10 simultaneous | 10/10 | 10/10 | 10 → 10 | 3.241 → 0.846 s | 2.701 → 0.199 s |
| 50 simultaneous | 50/50 | 50/50 | 50 → 50 | 11.769 → 4.107 s | 12.831 → 1.094 s |
| 100 simultaneous | 100/100 | 100/100 | 100 → 100 | 25.022 → 7.536 s | 24.856 → 3.239 s |
| 200 simultaneous | 112/200 | 106/200 | 112 → 106 | 28.489 → 8.094 s | 27.859 → 3.599 s |
| 10 staggered with meter/SSE, 3 cycles | 30/30 | 30/30 | 30 → 30 | 1.067 → 0.201 s | 0.361 → 0.082 s |

At 200 offered Starts the baseline accepted 155 and returned 45 HTTP 500 responses from Prisma transaction acquisition timeouts. It left 43 proven-unsent UNKNOWN commands and 43 START_REQUESTED sessions. The candidate accepted 106 and returned 94 HTTP 503 admission responses before creating durable work. All 106 admitted sessions dispatched, charged, stopped and finalized, with no HTTP 500s or unresolved benchmark commands. The end-user completion rate was 53%, compared with 56% on the baseline. Checkout p99 fell from 1.555 s to the benchmark timer's sub-millisecond bucket. The two results establish safer explicit backpressure and lower dispatch latency, while the 200-request acceptance gate remains unmet.

In the forced restart experiment, PostgreSQL retained non-null microsecond wire markers for two commands and null markers for two proven-unsent commands. The earlier reconciliation query compared an exact PostgreSQL timestamp to JavaScript's millisecond representation. It marked only the two null rows UNKNOWN and the two transmitted rows stayed SENDING. The correction rechecks status, dispatch class, and the relevant expiry predicate inside the update, preserves the wire markers and emits a single reconciliation record. A PostgreSQL regression fixture uses a `.123456` marker and verifies the UNKNOWN classification, immutable marker and idempotent second sweep.

The repeat at `6e0301e62baf2d9ec6b45a0b942b21187042ecd5` killed and restarted the isolated worker and gateway process. It verified two `EXPIRED_BEFORE_SEND` commands and two `SENDING_STALE` commands, one of each classification per OCPP version, then authenticated a reconnect without another BootNotification. The simulator observed zero duplicate Start frames and the database contained zero physical starts and zero invoices for those four requests. The charging-evidence regression passed separately against another VPS-local database.

| Candidate CALL limit | 50-lifecycle completion | Start p95 | Stop p95 |
|---:|---:|---:|---:|
| 5, standard configuration | 50/50 | 4.107 s | 1.094 s |
| 8 | 50/50 | 3.423 s | 1.160 s |
| 16 | 50/50 | 2.568 s | 0.596 s |
| 32 | 50/50 | 2.089 s | 0.678 s |

The 100-request repeat at 32 slots completed all 100 lifecycles with 4.473 s Start and 0.926 s Stop p95. Across the 10-request cap sweeps, Start p95 ranged from 0.551 to 0.876 s and Stop p95 from 0.177 to 0.282 s. Higher limits remain operational settings subject to deployment-specific capacity review. The larger-load result does not support raising the production default on its own.

The final 200-request experiment used 32 CALL slots and a 16-connection pool. It admitted and completed 155 lifecycles, returned 45 HTTP 503 responses and recorded zero HTTP 500s, no sampled lock waiter and no unresolved commands. Start and Stop dispatch p95 were 7.725 s and 3.924 s. Start HTTP p95 was 2.333 s and Start queue-to-marker p95 was 5.346 s. The pool checkout p99 stayed below the benchmark's 1 ms resolution and the peak application admission queue was 190. This still misses the latency and offered-request success gates. The additional connections improved completion from 106 to 155, while the settings were changed together and their individual effects cannot be separated by the 200-request comparison.

In the synchronized SSE comparison the simulator waited for the initial authenticated event before publishing a meter sample. The subsequent meter-event p95 was 1.986 s on baseline and 1.976 s on the final candidate. Both revisions completed all four trace lifecycles with exact register, energy, session transition and invoice assertions. The same trace's Start/Stop p95 were 0.824/0.832 s on baseline and 0.190/0.058 s on the final candidate. The earlier unaligned initial-event probe measured different subscription phases. Treat the synchronized measurement as a polling-cadence comparison, with a small sample.

Read-only normalized catalog digests matched between production Neon and the synthetic VPS schema for 822 application columns, 296 constraints, 287 indexes, 191 RLS policies, 17 application triggers and the configuration of three security-definer routines. This excludes the extension-owned `spatial_ref_sys` table. It does not compare live records, extension internals, or production role memberships. Keep Neon authoritative until a separately approved migration verifies record totals, sequence positions, financial sums and restore from the actual source. A database cutover requires a quiesced single writer and an explicit plan to preserve any post-cutover writes before failback. An application rollback can select the previous package while retaining the same authoritative database.

The synthetic base backup passed `pg_verifybackup`. A separate loopback restore replayed archived WAL to a named point and returned one record written before the marker, zero records written after it, and all 24 applied migrations. The restore service was then stopped. The off-server copy was encrypted for the local recipient with AES-256-GCM and verified by authenticated decryption and archive inspection. It contains the backup manifest and archived WAL. The 203,832,997-byte ciphertext SHA-256 is `bb1475815f46944cadeba23fc17f94a90426c9f119de20a77ebb5bc31bf4b24f`. Production runs on its original database and release. A production backup destination, RPO/RTO and live-data restore acceptance still require a separate cutover decision.

**Acceptance remains NO-GO.** The VPS-local 10-request and staggered 30-lifecycle runs met the dispatch target. The 50-request tuned Start run remained above 2 s, and the 100/200 request runs missed the Start target or shed requests. Both OCPP versions passed the staged evidence and restart checks. These runs cannot demonstrate 99.9% success under an agreed production workload or new hardware interoperability.

## Focused audit corrections

The comparison base is the physically tested `f8941b581f568168d39b2a14938e512353e97f7d`. The audited PR head `1939b3355636e61fd579465bdebc39177a6c0020` contains 32 changed paths relative to that base. The focused runtime changes add one path, the readiness controller. This report and benchmark script were already in the audited diff.

Database admission now reserves one permit each for protocol evidence, Stop and lease renewal. The remaining seven permits at pool 10, or thirteen at pool 16, are shared in arrival order. The combined dispatch scan can use the Stop lane. Each claim still runs in its existing command-specific lane, and the per-charger CALL serialization and capacity limit are independent of database permits. Readiness keeps its 200/503 contract and reports capacity pressure separately from database/PostGIS failure. The admission queue has a two-second wait and a bounded backlog.

The previous four-lifecycle SSE numbers measured the time from simulator ACK receipt to the first matching stream snapshot. The corrected harness records three monotonic timestamps per submitted meter reading: immediately before sending the OCPP frame, on receipt of the matching OCPP ACK, and on parsing the matching SSE snapshot. A negative ACK-to-visible value means the snapshot was observed before the simulator saw its protocol reply. The stream stays open through later meter updates and physical end. A coalesced or absent sample counts as missed, even if the stream later emits a newer reading. The separate expiry scenario tests the existing 60-second lifetime, authenticated reconnect and termination after logout.

### File-by-file disposition

Keep all rows below. The disposition **Fixed** indicates an audit correction to an existing PR change. **Added** indicates a path introduced during the focused correction. OCPP protocol behavior is checked against the OCA versions and the concrete transport references; application-specific rules use the physical baseline and the listed regression. Links are below the matrix.

| Changed file | Reason and change | Baseline behavior retained / operational impact | Validation and reference | Disposition |
|---|---|---|---|---|
| `.env.example` | Document pool size 10 and CALL limit 5 | Existing sample URL, blank secrets and opt-in worker retained | Config bounds; accepted operational configuration | Keep |
| `.github/workflows/ci.yml` | Check the pinned formatter on two specified files | Security guard, migrations, coverage and integration checks still run | Push and PR checks | Keep |
| `.prettierignore` | Exclude generated/vendor and other unsuitable formatter paths | Runtime source and packaging unchanged | Formatter check | Keep |
| `.prettierrc.json` | Define explicitly invoked formatting | No automatic reformat of baseline code | Formatter check | Keep |
| `docs/OCPP-DISPATCH-PERFORMANCE.md` | Document measured results, rollout gates and rollback semantics | No runtime effect | Issue #20 and sanitized evidence | Fixed |
| `package-lock.json` | Pin Prettier supply-chain metadata | Existing runtime package resolution retained | Build, npm audit and runtime SBOM | Keep |
| `package.json` | Add manual formatting scripts and pinned Prettier dev dependency | Existing deployment scripts and runtime packages retained | Build, lint and format check | Keep |
| `scripts/benchmark-ocpp-dispatch.ts` | Exercise HTTP, PostgreSQL, serial OCPP, SSE, recovery and capacity with synthetic data | Corrected SSE timing, offered denominators and bounded focused cases; stage-only overhead | Raw traces and scenario output; Issue #20, OCA, PostgreSQL statistics | Fixed |
| `scripts/verify-charging-evidence.ts` | Preserve the stale-send microsecond fixture and post-commit notification stub | Existing immutable evidence, replay and invoice checks retained | PostgreSQL charging-evidence suite; PostgreSQL date/time precision | Keep |
| `scripts/verify-ocpp-websocket.ts` | Exercise final Start safety after claim, including suspension, revocation, expiry and cancellation state | Existing real WS protocol and transaction regressions retained | PostgreSQL/WS suite; OCA and lifecycle rules | Keep |
| `scripts/verify-reservations.ts` | Wire the test stub for the post-commit notification | Existing actual concurrent start/cancel, booking, access and billing assertions retained | Reservation integrations | Keep |
| `scripts/verify-rls-context.ts` | Exercise pooled transaction context reuse | Caller, tenant and platform settings remain transaction-scoped | RLS integration; PostgreSQL configuration functions | Keep |
| `src/config/env.ts` | Validate pool 10–40 and CALL 2–32 with defaults 10 and 5 | Existing environment parsing and API shape retained; limit selection remains operational | Bound and capacity regression; node-postgres sizing | Keep |
| `src/database/database-admission.ts` | Bound acquisition backlog before checkout and share unused ordinary capacity | Protocol, Stop and lease each retain isolated progress capacity; 503 when admission expires | Unit admission test plus seven real held PostgreSQL transactions; node-postgres pool | Fixed |
| `src/database/prisma.service.ts` | Use configured pool, one parameterized RLS setting statement, and admission around checkouts | Same transaction-scoped RLS; pre-callback P2028 maps to 503 with checkout source | Pool, RLS and customer/admin regressions; node-postgres and PostgreSQL | Fixed |
| `src/modules/auth/access.guard.ts` | Classify the existing Stop route's access-token transaction for protected capacity | Same access verification and guard result | Auth suite, real protected Stop, owner isolation | Keep |
| `src/modules/charging/billing-settings.ts` | Resolve preset and override settings in one ordered read | Decimal arithmetic, null/zero/false inheritance, tariffs and deferred billing retained | Billing and reservation suites | Keep |
| `src/modules/charging/charging-session-ownership.guard.ts` | Use a narrow owner lookup before stream admission | Same owner boundary and UUID parsing | Customer HTTP/SSE ownership | Keep |
| `src/modules/charging/charging.service.ts` | Batch existing snapshot reads, classify SSE and reauthenticate during polling | Legacy energy register, units, phase evidence, two-second cadence and 60-second stream lifetime retained | Charging contract and customer HTTP, repeated-meter and reconnect tests | Keep |
| `src/modules/health/health.controller.ts` | Distinguish a rejected capacity request from failed database/PostGIS check and log only categories | Same route, method and status envelope; capacity reason changes the 503 message | Readiness unit and mixed pressure checks | Added |
| `src/modules/ocpp/ocpp-command-outbox.service.ts` | Batch the claim query, bound dispatch slots, reserve one slot for Stop, and recover markers at PostgreSQL precision | Selection/claim/fence, expiry, sent marker and uncertain-outcome rules retained | PostgreSQL SQL ranking and crash cases; CitrineOS and PostgreSQL | Keep |
| `src/modules/ocpp/ocpp-command-router.ts` | Add claim-to-send correlation timing | Same one-CALL-per-socket serialization, timeout and response correlation | Router capacity, lease and crash tests; Mobility House and ocpp-rpc | Keep |
| `src/modules/ocpp/ocpp-command-worker.service.ts` | Coalesce durable-work hints and process capacity release, keep polling, and protect SQL discovery of Stops | Independent reconciliation, persisted claims, bounded per-device dispatch and restart semantics retained | Pressure, polling and worker failure regressions; SteVe and CitrineOS | Fixed |
| `src/modules/ocpp/ocpp-connection-lease.service.ts` | Combine per-frame credential and lease verification in one checkout | Current epoch and post-lock expiry checks remain; no authorization cache | Lease and reconnect suite; PostgreSQL row locks | Keep |
| `src/modules/ocpp/ocpp-customer-start.service.ts` | Consolidate Start admission reads and wake dispatch after commit | Existing connector, capability, customer/tenant/vehicle, reservation, tariff, lifecycle and idempotency guards | Charging, reservation, security and physical-trace cases | Keep |
| `src/modules/ocpp/ocpp-customer-stop.controller.ts` | Tag the existing route for Stop DB authentication capacity | Same route, method, request and response | Real HTTP Stop pressure and owner denials | Keep |
| `src/modules/ocpp/ocpp-customer-stop.service.ts` | Protect the Stop request's DB work and notify after commit | Owned session, unresolved physical target and idempotent command retained | Stop, replay, crash and invoice scenarios | Keep |
| `src/modules/ocpp/ocpp-device.repository.ts` | Combine credential verification and guarded current-connection dispatch queries | Current token, credential, connector, reservation and epoch still gate Start/Stop | Both-version final-fence and credential regression; PostgreSQL row locks | Keep |
| `src/modules/ocpp/ocpp-gateway.service.ts` | Bound per-socket backlog and retain authoritative checks at final send | Basic Auth, boot/reconnect, protocol and evidence fencing retained; 1013 on frame 33 when 32 pending | Both-version inbound replay, lease and OCA tests; ocpp-rpc transport pattern | Keep |
| `src/modules/ocpp/ocpp-operations.service.ts` | Include oldest pending physical command age | Existing owner-scoped Admin access and reconciliation counters retained; additive internal diagnostic | Existing HTTP authorization and worker logs | Keep |
| `tests/charging-contract.test.ts` | Adapt snapshot fixtures to fewer queries | Existing response assertions cover legacy meter and telemetry | Node charging suite | Keep |
| `tests/ocpp-command-capacity.test.ts` | Verify scheduling, protected capacity and readiness classifications | Existing router and protocol assertions retained | Node capacity suite and actual PostgreSQL corroboration | Fixed |
| `tests/pending-start-timeout.test.ts` | Cover coalesced wakes, independent worker failures and pending-start recovery | Existing expiry and physical safety assertions retained | Node pending-start suite | Keep |

The baseline uses the same API paths, request methods, DTOs and schema. The readiness 503 text change and gateway overload close are intentional. The worker uses `oldestPendingChargingCommandAgeMs` internally. The existing Admin route builds its own response and does not expose that field. No persistence changes are required. The dependency change versus that baseline is Prettier in dev dependencies. The focused correction adds no dependencies. The pre-existing low-severity minimatch advisory is separate from the latency results.

Reference paths used in the review are the [CitrineOS router receiver](https://github.com/citrineos/citrineos-core/blob/4fd7599b91c2fb6e6065e7c9b94be69880cced27/packages/ocpp/src/transport/queue/rabbit-mq/router-receiver.ts), [SteVe messaging configuration](https://github.com/steve-community/steve/blob/f3eeda39e05e9bc9b527adfb1a374df6c9408615/src/main/java/de/rwth/idsg/steve/config/MessagingConfiguration.java), [Mobility House ChargePoint transport](https://github.com/mobilityhouse/ocpp/blob/b141ce5e6ab8cac949f2304238d29805ed110e87/ocpp/charge_point.py), [ocpp-rpc `lib/client.js`](https://github.com/mikuso/ocpp-rpc/blob/9a8ef4a5e85e39b5def30588ab0b8c7ff04aef7f/lib/client.js), [OCA protocols](https://openchargealliance.org/protocols/open-charge-point-protocol/), [PostgreSQL statistics](https://www.postgresql.org/docs/17/monitoring-stats.html), [explicit locking](https://www.postgresql.org/docs/17/explicit-locking.html), [configuration functions](https://www.postgresql.org/docs/17/functions-admin.html), [date/time types](https://www.postgresql.org/docs/17/datatype-datetime.html), and the [node-postgres pool](https://node-postgres.com/apis/pool).

### Focused safety regressions

| Scenario | OCPP 1.6J and 2.0.1 evidence |
|---|---|
| Admission under real SQL and HTTP contention | Seven ordinary PostgreSQL transactions held virtual transaction locks while two Start CALLs occupied the two ordinary CALL slots. Customer and authorized Admin reads worked before contention. Profile, station, session history, invoice, reservation and Admin requests returned 503 while held. The Stop scan retained capacity and returned true ownership through the same epochs. Stops reached their chargers in 175 ms and 133 ms. Meter ingestion and an independently invoked lease renewal progressed. Both SSE streams observed completion and each session had one invoice. |
| One socket at its inbound frame limit | With a lease row held, the first frame blocked while 31 more were read. The queued set included a Stop CALLRESULT and transaction end evidence. The socket answered a control Ping at 32 frames and closed 1013 on frame 33. Each old Stop remained UNKNOWN with a send marker. Authenticated successors used newer epochs and replayed end evidence twice. Each session had one invoice and zero repeated physical CALLs. |
| Active transactions across SIGKILL | Both protocols were tested after Stop send while response/evidence was withheld, and again when physical end was committed before the simulator read its response. Every recovered transaction finalized with one invoice and zero repeated physical CALLs. |
| Original crash regression | Two proven-unsent Starts and two sent/uncertain Starts survived restart and authenticated reconnect. Database evidence recorded zero physical starts and zero invoices. |
| Authenticated cancellation at final Start validation | A confirmed synthetic reservation and its committed Start paused just before final authorization. The real API returned 409 `RESERVATION_START_UNRESOLVED`; the transaction showed CONFIRMED / START_REQUESTED / SENDING with no send marker. After release, the Start sent once. Valid physical evidence completed the reservation and produced one invoice. |
| SSE stream lifetime and authorization | Initial authenticated samples arrived on both connections. Stream expiry was 60.013 s and 60.018 s, each reconnected once, logout closed the streams within 1.98 s, and subsequent subscriptions returned 401. The separate repeated-meter trace opened two streams and received both terminal snapshots. Four of six meter observations were visible, two were coalesced or missed, and none arrived before the ACK in that run. |
| Seed isolation | The owner scanned all 72 app relations on each fresh template clone. A deliberately reused synthetic database failed preflight on `public.charger_capabilities` before any seed work. |

### Command-correlated latency sample

Four synthetic commands were traced on the VPS loopback database with independent monotonic marks. Each SQL fingerprint is a truncated SHA-256 of whitespace-normalized parameterized SQL. The raw trace includes per-query timings, process-monotonic boundaries, first ranked scan, transaction claim, final fence, actual socket send, accepted response and first commit after the response. The longest captured pre-send SQL is selected from the command's HTTP and worker spans, with its start at or after the offered timestamp and its end at or before `socketSendInvoked`. This bounds the measurement to that phase; an inherited asynchronous trace context alone does not establish a command's critical path. The first ranked selection is associated with the command separately. Inclusive intervals overlap. The remainder merges intervals before subtraction. The ranking scan is recorded separately, so part of its duration can appear in that remainder.

| Protocol / command | Request to simulator | Guard | First ranked result from request | Claim transaction | Final fence | Longest captured pre-send client SQL | Max admission / checkout | Response to durable commit | Unattributed through socket send |
|---|---:|---:|---:|---:|---:|---|---:|---:|---:|
| 1.6J Start | 231.66 ms | 9.56 ms | 140.15 ms | 21.60 ms | 58.73 ms | `b66717a8190be2f6` 18.68 ms | 0.04 / 0.55 ms | 10.94 ms | 55.55 ms |
| 1.6J Stop | 63.83 ms | 3.75 ms | 37.77 ms | 9.37 ms | 12.17 ms | `046babdbc6bc117d` 7.54 ms | 0.01 / 0.10 ms | 7.86 ms | 11.44 ms |
| 2.0.1 Start | 226.23 ms | 16.41 ms | 132.58 ms | 24.15 ms | 42.28 ms | `cd1110a616444cae` 9.11 ms | 0.05 / 0.60 ms | 8.52 ms | 57.00 ms |
| 2.0.1 Stop | 51.98 ms | 3.10 ms | 25.35 ms | 5.18 ms | 13.21 ms | `6b50b51e67a3a057` 3.15 ms | 0.01 / 0.11 ms | 8.96 ms | 8.89 ms |

The 1.6J Stop's longest captured pre-send statement matches its first ranked selection. The 2.0.1 Stop's first ranked selection was `99fe39c392a958ba`, from 8467.026913 to 8470.031450 ms (3.005 ms). Its longest captured pre-send SQL was the 3.155 ms statement shown above. The previously listed `046babdbc6bc117d` statement ran from 8523.621882 to 8531.372519 ms, after socket send at 8495.848639 ms, the accepted response at 8512.178376 ms and the first subsequent commit at 8521.133626 ms. That later scan cannot explain this Stop's pre-send latency. All timestamps here are process-monotonic milliseconds from `spans3` in the [raw evidence](evidence/pr21/README.md).

The largest measured Start boundaries were reaching the first ranked result and running the final fence, with low checkout wait on this staging sample. SQL timings are client elapsed and include transport and any wait. The same-role observer samples lock waiters, so its counts can miss brief waits. Historical production evidence retained queue and send markers but lacked per-query timings. The exact database claim, lock, network and event-loop shares of the original physical delays remain unresolved. [Issue #20](https://github.com/mustafaa-zaman/ev-charger-backend/issues/20)

### Sustained authenticated SSE workload

Each build used ten alternating-version fixtures for three cycles, with two Starts offered every 750 ms. Every session opened a live stream after physical start, synchronized on its first authorized snapshot, submitted three meter updates 2.3 seconds apart, and completed through Stop and invoice issuance.

| Measurement | Physical baseline | Candidate |
|---|---:|---:|
| Start / Stop p95 | 1.002 / 1.113 s | 0.173 / 0.049 s |
| Completed lifecycles / offered Starts | 30/30 | 30/30 |
| Streams reaching terminal snapshot | 30/30 | 30/30 |
| Meter-send-to-visible p95 | 2.026 s | 2.002 s |
| Signed ACK-to-visible p95 | 1.998 s | 1.985 s |
| Meter readings observed / sent | 60/90 | 60/90 |
| Early stream termination, stream failure, before-ACK observation | 0, 0, 0 | 0, 0, 0 |

The last measurement in each cycle is followed immediately by Stop. The endpoint exposes snapshots at its existing cadence, and samples can be coalesced. The recorded misses are included alongside stream and lifecycle success.

### Matched VPS-local burst results

Each repeated burst row pools two fresh isolated runs of the defined burst, with protocols alternated evenly: baseline `b…r3` / `b…r4` and candidate `c…r2` / `c…r3`. Startup created a new process, probed the database, then booted and refreshed the synthetic chargers before offering the workload. Burst runs submitted the configured number of Start HTTP commands together. Each successful physical Start made its session eligible for an offered Stop. Start and Stop cells show offered / HTTP 201 admitted / received on the simulator wire. The completion denominator includes every offered Start. Latency percentiles use all received wire frames, using nearest-rank p95 after pooling the trials. Failures and unoffered Stops remain visible in the counts and raw data. Each start/finish UTC timestamp and both effective concurrency settings are recorded in the [evidence archive](evidence/pr21/README.md).

The baseline `b…r1` / `b…r2` attempts failed during setup and offered zero requests. Candidate `c…r1` runs did offer workloads and are retained below; they are not setup failures. The archived evidence does not document a prospectively specified rule for choosing only two of the three candidate repetitions. The two-repetition table is preserved with its exact run labels, followed by all three candidate repetitions as a sensitivity check. The additional 200-request repetition overlapped other tests, as detailed below, and does not qualify as an isolated comparison.

| Build / configuration | Offered Starts | Protocol | Start O/A/W | Stop O/A/W | Complete / offered Starts | Start p95 s | Stop p95 s | HTTP 503 / 500 |
|---|---:|---|---:|---:|---:|---:|---:|---:|
| Baseline, pool 10 / CALL 4 | 10 × 2 | all | 20/20/20 | 20/20/20 | 20/20 | 2.387 | 2.760 | 0 / 0 |
| Baseline, pool 10 / CALL 4 | 10 × 2 | 1.6J | 10/10/10 | 10/10/10 | 10/10 | 2.387 | 2.763 | 0 / 0 |
| Baseline, pool 10 / CALL 4 | 10 × 2 | 2.0.1 | 10/10/10 | 10/10/10 | 10/10 | 2.394 | 2.749 | 0 / 0 |
| Candidate, pool 10 / CALL 5 | 10 × 2 | all | 20/20/20 | 20/20/20 | 20/20 | 0.855 | 0.183 | 0 / 0 |
| Candidate, pool 10 / CALL 5 | 10 × 2 | 1.6J | 10/10/10 | 10/10/10 | 10/10 | 0.855 | 0.195 | 0 / 0 |
| Candidate, pool 10 / CALL 5 | 10 × 2 | 2.0.1 | 10/10/10 | 10/10/10 | 10/10 | 0.921 | 0.176 | 0 / 0 |
| Baseline, pool 10 / CALL 4 | 50 × 2 | all | 100/100/100 | 100/100/100 | 100/100 | 11.918 | 12.851 | 0 / 0 |
| Baseline, pool 10 / CALL 4 | 50 × 2 | 1.6J | 50/50/50 | 50/50/50 | 50/50 | 12.836 | 12.860 | 0 / 0 |
| Baseline, pool 10 / CALL 4 | 50 × 2 | 2.0.1 | 50/50/50 | 50/50/50 | 50/50 | 11.916 | 12.828 | 0 / 0 |
| Candidate, pool 10 / CALL 5 | 50 × 2 | all | 100/100/100 | 100/100/100 | 100/100 | 3.976 | 1.101 | 0 / 0 |
| Candidate, pool 10 / CALL 5 | 50 × 2 | 1.6J | 50/50/50 | 50/50/50 | 50/50 | 3.976 | 1.139 | 0 / 0 |
| Candidate, pool 10 / CALL 5 | 50 × 2 | 2.0.1 | 50/50/50 | 50/50/50 | 50/50 | 3.998 | 1.045 | 0 / 0 |
| Baseline, pool 10 / CALL 4 | 100 × 2 | all | 200/200/200 | 200/200/200 | 200/200 | 24.849 | 24.858 | 0 / 0 |
| Baseline, pool 10 / CALL 4 | 100 × 2 | 1.6J | 100/100/100 | 100/100/100 | 100/100 | 24.852 | 24.861 | 0 / 0 |
| Baseline, pool 10 / CALL 4 | 100 × 2 | 2.0.1 | 100/100/100 | 100/100/100 | 100/100 | 24.848 | 24.845 | 0 / 0 |
| Candidate, pool 10 / CALL 5 | 100 × 2 | all | 200/200/200 | 200/200/200 | 200/200 | 7.241 | 3.087 | 0 / 0 |
| Candidate, pool 10 / CALL 5 | 100 × 2 | 1.6J | 100/100/100 | 100/100/100 | 100/100 | 7.241 | 3.057 | 0 / 0 |
| Candidate, pool 10 / CALL 5 | 100 × 2 | 2.0.1 | 100/100/100 | 100/100/100 | 100/100 | 7.230 | 3.108 | 0 / 0 |
| Baseline, pool 10 / CALL 4 | 200 × 2 | all | 400/332/224 | 224/224/224 | 224/400 | 29.263 | 28.845 | 0 / 68 |
| Baseline, pool 10 / CALL 4 | 200 × 2 | 1.6J | 200/168/111 | 111/111/111 | 111/200 | 28.607 | 28.853 | 0 / 32 |
| Baseline, pool 10 / CALL 4 | 200 × 2 | 2.0.1 | 200/164/113 | 113/113/113 | 113/200 | 29.271 | 28.835 | 0 / 36 |
| Candidate, pool 10 / CALL 5 | 200 × 2 | all | 400/354/354 | 354/354/354 | 354/400 | 12.656 | 7.061 | 46 / 0 |
| Candidate, pool 10 / CALL 5 | 200 × 2 | 1.6J | 200/177/177 | 177/177/177 | 177/200 | 12.689 | 7.045 | 23 / 0 |
| Candidate, pool 10 / CALL 5 | 200 × 2 | 2.0.1 | 200/177/177 | 177/177/177 | 177/200 | 12.628 | 7.082 | 23 / 0 |
| Candidate, pool 10 / CALL 16 | 50 | all | 50/50/50 | 50/50/50 | 50/50 | 2.467 | 0.591 | 0 / 0 |
| Candidate, pool 16 / CALL 16 | 50 | all | 50/50/50 | 50/50/50 | 50/50 | 2.734 | 0.641 | 0 / 0 |
| Baseline sustained meter/SSE | 30 | all | 30/30/30 | 30/30/30 | 30/30 | 1.002 | 1.113 | 0 / 0 |
| Candidate sustained meter/SSE | 30 | all | 30/30/30 | 30/30/30 | 30/30 | 0.173 | 0.049 | 0 / 0 |

#### Retained candidate repetitions and sensitivity

These rows use the recorded pool 10 / CALL 5 configuration. The first-repetition columns identify the candidate workloads omitted from the two-repetition table. The pooled columns include `c…r1`, `c…r2` and `c…r3`, with every offered Start in the denominator and nearest-rank p95 over received wire frames.

| Starts per run | First repetition complete / offered | First repetition Start / Stop p95 s | All three complete / offered | All three Start / Stop p95 s | All three HTTP 503 / 500 |
|---:|---:|---:|---:|---:|---:|
| 10 | 10/10 | 0.787 / 0.238 | 30/30 | 0.855 / 0.195 | 0 / 0 |
| 50 | 50/50 | 4.207 / 1.152 | 150/150 | 4.044 / 1.137 | 0 / 0 |
| 100 | 100/100 | 7.531 / 3.803 | 300/300 | 7.353 / 3.689 | 0 / 0 |
| 200, overlap in first repetition | 185/200 | 13.670 / 7.098 | 539/600 | 13.088 / 7.082 | 61 / 0 |

On 2026-12-15 UTC, `c200r1` ran from 19:10:18 to 19:11:27, overlapping `pressure4` (19:10:19–19:10:28) and `spans3` (19:10:28–19:10:38). It completed 185 lifecycles and returned 15 HTTP 503s. The 200-request pooled sensitivity row therefore includes a run with overlapping test activity and is disclosed for completeness; it is not an additional isolated benchmark. The 10, 50 and 100 request sensitivity rows retain all three recorded candidate repetitions. None of these additional results establishes a previously unmet acceptance gate.

At 50 simultaneous Starts, changing only the CALL limit from 5 to 16 moved the Start p95 from 3.976 s across the matched default runs to 2.467 s in the single tuning run. Changing only the pool from 10 to 16 with CALL held at 16 yielded 2.734 s. These samples leave the 50-request gate above 2 seconds and do not support raising the pool or CALL default for production.

At 200 starts per run, the focused candidate delivered 354/400 Starts and all 354 offered Stops. It returned 46 HTTP 503s and zero HTTP 500s. All admitted candidate sessions completed and both batches ended with zero pending, sending or UNKNOWN commands. The physical comparator delivered 224/400 Starts and 224 offered Stops. It returned 68 HTTP 500s and retained 108 START_REQUESTED sessions corresponding to UNKNOWN / EXPIRED_BEFORE_SEND commands with null send markers. Offered-request success for the focused candidate at this load was 88.5%, below the 99.9% target. The raw dataset contains all per-command states, including incomplete sessions.

**Production acceptance is NO-GO.** The 10-request and staggered profiles passed the latency gate in isolation. The 50, 100 and 200 request bursts still exceed the Start p95 target. The 100 and 200 request bursts also missed the Stop latency target, and the 200-request burst missed the offered-success target. The same-region application-to-Neon production path, the historical per-query RCA and changed-build physical charger compatibility remain open. The sample size and observed failures leave the 99.9% reliability claim unproven. This correction verifies repository sources and archived staging evidence; it does not verify the live production release or current service state.
