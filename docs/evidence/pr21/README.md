# PR #21 audit evidence

[Review and benchmark results](../../OCPP-DISPATCH-PERFORMANCE.md)

| Item | Provenance |
|---|---|
| Physical comparator | `f8941b581f568168d39b2a14938e512353e97f7d`, existing VPS benchmark build from the baseline source |
| Focused application | `ba9dce04142bbc12cdd4bc32791d45436a6b9437` runtime logic. The staged build preceded the same commit's Swagger-only readiness description edit. |
| Matched harness | `ba9dce04142bbc12cdd4bc32791d45436a6b9437` · SHA-256 `e87a6eeaf786531639759b44a1a74bef2426173778a68b7213cb7803dc681a6b` |
| Expanded trace and pressure harness | `6c52ee2e3044a2404d9c34d50c2b98c7d87993e4` · SHA-256 `835d96854b31e49315e28bb5d1f065a670e16d7c5cc95ef0b48997d522449ec3` · case labels `spans3` and `pressure4` |
| Runtime | Node 22.23.5, PostgreSQL 17.12, PostGIS 3.7.0, loopback HTTP and authenticated WebSockets for 1.6J and 2.0.1 |
| Application/driver budgets | Benchmark process CPU quota 150%, memory cap 1400 MiB. Runtime pool sizes 10 or 16. See the row-level manifest for CALL limits. |
| Staging endpoint | PostgreSQL loopback listener `127.0.0.1:55462` |
| Staging environment | `/var/lib/stoshi-perf21/benchmark.env`, `root:root`, mode `0600`. Parent `/var/lib/stoshi-perf21` and `/var/lib` both `root:root`, mode `0755`. |
| Schema | Fresh disposable template created from PostgreSQL `template0`, PostGIS enabled, all 24 existing repository migrations applied. Migrator and restricted application roles were distinct. |
| Data provenance | Fresh clones from the disposable template. The harness disables RLS filtering for the owner check and fails on a populated application relation, then restores the session's RLS setting. It checks 72 public relations. Only migration bookkeeping and the extension-owned `public.spatial_ref_sys` are exempt. All subsequently seeded accounts, devices, stations and billing records are synthetic. |
| Older catalog cross-check | Production Neon and the VPS synthetic schema previously matched 822 application columns, 296 constraints, 287 indexes, 191 policies, 17 triggers and three security-definer configurations. Production PostGIS was 3.5.7. The ordered digest for the 24 migration checksums was `816f57245bb257a8cdfa9fc57a0eb9b2`. |
| Historical production status | Earlier read-only inspection identified `ev-charger.service` active at `f8941b5` with `NRestarts=0`. The original timestamped service snapshot was unavailable for this evidence bundle. |
| Backup and restore | Prior `pg_verifybackup` and PITR outputs are in the evidence. Authenticated decryption and archive inspection verified the retained off-server synthetic copy. Ciphertext SHA-256 `bb1475815f46944cadeba23fc17f94a90426c9f119de20a77ebb5bc31bf4b24f` over 203,832,997 bytes. The archive contains synthetic DB data and is retained separately. |
| Runtime SBOM | CycloneDX generated 2026-12-15 16:59 UTC with npm 11.19 from the unchanged runtime graph, lockfile SHA-256 `0dd19ac1bfc45ea1c4b83ba28a80d4cedd864a2ff88bf98fc4479230538e6e3e`. |

## Reproduction

Use an isolated loopback database with the existing migrated schema and distinct owner/runtime credentials. Supply the approved test environment outside the command line. Each invocation needs a fresh disposable database name matching the harness guard.

```sh
npm ci --ignore-scripts
npm run build
DB_VERIFY_DATABASE=ev_charger_ocpp_verify_synthetic PERF_CHARGERS=2 PERF_TRACE=1 PERF_SSE_CLIENTS=2 PERF_EXTRA_METER_UPDATES=2 PERF_METER_INTERVAL_MS=2300 node --import tsx scripts/benchmark-ocpp-dispatch.ts
```

For the focused scenarios use `PERF_CHARGERS=4` and select `PERF_SAFETY_SCENARIO=pressure|inbound|sse|cancel` as a single setting. Pressure also requires `DATABASE_POOL_MAX=10 OCPP_MAX_CONCURRENT_CHARGERS=3`. Process-kill cases use `PERF_ACTIVE_CRASH=1` or `PERF_CRASH_TEST=1` separately. The active-evidence test pauses simulator reads, waits for the durable end marker, sends SIGKILL to the isolated child, and replays the same protocol evidence after reconnect. That boundary proves commit before the simulator consumed the reply. Server kernel write timing remains outside the capture.

Both original application workflows passed. The final executable change also passed push and PR CI. The PR workflow completed the dependency audit, fixture security matrix, protocol coverage, and PostgreSQL/WebSocket, charging, lease and reservation suites. [Application push CI](https://github.com/mustafaa-zaman/ev-charger-backend/actions/runs/49623010888) · [Application PR CI](https://github.com/mustafaa-zaman/ev-charger-backend/actions/runs/49623026560) · [Executable push CI](https://github.com/mustafaa-zaman/ev-charger-backend/actions/runs/49624385473) · [Executable PR CI](https://github.com/mustafaa-zaman/ev-charger-backend/actions/runs/49624400032)

The PostgreSQL warning observed during optional mixed-load profiling points to a queued invoice `credit_notes` relation query through Prisma, fingerprint `9ea06af28742294d`. This is separate from the tested physical command path. Exact original production SQL timings, server-only lock durations, changed-build testing on hardware, and formal certification are outside this evidence.

## Portable artifacts

| File | Contents | SHA-256 |
|---|---|---|
| [Current VPS results](current-vps-results.json.gz) | Raw per-trial outcomes, scenario evidence, arrival and response times, exact UTC manifests, settings, role/listener metadata, migration checksums and existing restore output | `8096ffcf7d6f55595ccd4aa229d48c92c0ccf4538fac82f87b5389995d50ebb8` |
| [Previous VPS results](previous-vps-results.json) | The previously reported benchmark/control runs with their original sampling boundaries and restore output | `42edfc91705e6f0cf38906ebde3a2928b5816e3af16b06f695234ece8d77b2f6` |
| [Runtime SBOM](runtime-sbom.cdx.json) | CycloneDX for the unchanged runtime dependency graph | `ea86e9e03263ea8c89f5c034f63b275e75188062425b3e50cd419dd1c698fefb` |
| [Evidence index](README.md) | Reproduction commands and metadata for the other three additions | This document |

```sh
gzip -dc docs/evidence/pr21/current-vps-results.json.gz | jq '.cases.spans3.records[] | select(has("trials")) | .trials'
```

`b…r3` and `b…r4` supply the two baseline repetitions. `c…r2` and `c…r3` supply the two candidate repetitions. The first baseline setup failed at the staging working-directory boundary and the second had no ESM package manifest. They offered zero requests. Early focused launch or fixture failures are retained under their original labels. The reported focused outcomes use `pressure4`, `inbound2`, `cancel2`, `activecrash2`, `expiry2`, `origcrash2`, and `spans3`. Ensure `phase`, `scenario` and run labels are read together when comparing early failures with final checks.

The updated trace's lock observer connected as the synthetic app role so it could see that role's wait events. Earlier benchmark lock counts used a separate owner role with restricted visibility. Treat those counts separately. The existing low-severity dependency finding does not affect the latency totals. [minimatch advisory](https://github.com/advisories/GHSA-3924-r96c-gp9w)
