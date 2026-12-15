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

Candidate adds no dedicated infrastructure and leaves schema and dependency lockfiles unchanged. Prioritize a same-region staging measurement and the defined load and failure gates before production approval. Preserve both release artifacts and record the current SHA before the production cutover. Require zero active charging sessions and zero pending or sending commands. Use the existing systemd release selector, verify worker startup, HTTPS readiness, both protocol paths with supervised hardware, and watch dispatch, command errors, lease continuity and invoice reconciliation. If a gate fails, select and restart the preserved release with the same configuration, then verify readiness and command backlog. The authoritative queue remains PostgreSQL across either release.
