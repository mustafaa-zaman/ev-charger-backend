# PR #21 audit evidence

[Review and benchmark results](../../OCPP-DISPATCH-PERFORMANCE.md) · [Correction and audit log](corrections-log.md)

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
| Current correction scope | Repository sources and archived evidence were inspected. The physical comparator's source revision was verified in the repository; the live production host, deployed release and present service state were not re-inspected. |
| Backup and restore | Prior `pg_verifybackup` and PITR outputs are in the evidence. Authenticated decryption and archive inspection verified the retained off-server synthetic copy. Ciphertext SHA-256 `bb1475815f46944cadeba23fc17f94a90426c9f119de20a77ebb5bc31bf4b24f` over 203,832,997 bytes. The archive contains synthetic DB data and is retained separately. |
| Runtime SBOM | Pre-build CycloneDX regenerated 2026-12-15 20:36:18.114 UTC with Node 24.24.0, npm 11.21.3's formatter and Arborist 9.9.4 from the unchanged lockfile, SHA-256 `0dd19ac1bfc45ea1c4b83ba28a80d4cedd864a2ff88bf98fc4479230538e6e3e`. An explicit production-closure generator corrects omissions in the earlier artifact; details below. |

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
| Previous VPS results (`previous-vps-results.json`, 287,948 bytes) | Removed from the working tree as superseded by the current results. Recover with `git show 9bdfac22913593ffe281bfb293972129614590ba:docs/evidence/pr21/previous-vps-results.json` and verify the hash. | `42edfc91705e6f0cf38906ebde3a2928b5816e3af16b06f695234ece8d77b2f6` |
| [Runtime SBOM](runtime-sbom.cdx.json) | CycloneDX pre-build lockfile production closure, including resolved optional and peer dependencies | `69bb93f8e7f3b0030bd09138c7d325be981e4df06076faf31ef6c355da8b8e4f` |
| [generate-runtime-sbom.cjs](generate-runtime-sbom.cjs) | Production-closure generator and independent lockfile graph checks | `f1758e3802c09441b1976c47a8e8d36bd50b91c68c993976bd5535bf5db7e613` |
| [runtime-sbom-validation.json](runtime-sbom-validation.json) | Source hashes, tool versions, dependency counts and checks for the archived SBOM | `08840f44f4016e58ef99d6a83bf00f4db161a3982bb09d38232ae6103e66cff4` |
| [Evidence index](README.md) | Reproduction commands and metadata for the linked artifacts | This document |

The corrected SBOM contains 282 dependency components, 283 dependency entries including the application root, and 441 edges. It covers all 25 direct runtime dependencies, 86 scoped components and the `glob@14.0.6` → `minimatch@11.0.9` edge. The selection covers 284 runtime package locations including the root, excluding 117 development-only locations; duplicate package/version locations share a component with their dependency edges combined. The generator uses Arborist's virtual production graph and npm's CycloneDX formatter, then checks it against an independent traversal of the unchanged lockfile. This explicitly corrects the shared production/development packages omitted by the plain npm command. Generator SHA-256: `f1758e3802c09441b1976c47a8e8d36bd50b91c68c993976bd5535bf5db7e613`. Source hashes, generator identity and selection are also embedded in the SBOM metadata. This is a pre-build dependency inventory, not an inspection of packages installed on the live production host or a new vulnerability scan.

To regenerate from the repository root, use the recorded Node 24.24.0 environment with npm pinned to 11.21.3 and its Arborist dependency pinned to 9.9.4. Replace `<installed-npm-root>` with the actual npm package directory containing `package.json`, `lib/utils/sbom-cyclonedx.js` and `node_modules/@npmcli/arborist`.

```sh
node docs/evidence/pr21/generate-runtime-sbom.cjs . \
  '<installed-npm-root>' \
  docs/evidence/pr21/runtime-sbom.cdx.json \
  docs/evidence/pr21/runtime-sbom-validation.json
```

```sh
gzip -dc docs/evidence/pr21/current-vps-results.json.gz | jq '.cases.spans3.records[] | select(has("trials")) | .trials'
```

For the report's longest captured pre-send SQL, combine each trial's `startHttpTrace` or `stopHttpTrace` with the matching worker's `spans` and retain stages containing `SQL`. For the chosen `command` (`start` or `stop`), require `from >= trial[command + "OfferedAt"]` and `to <= trial.worker[command].socketSendInvoked`. Rank by `to - from` only after applying those boundaries. Read `firstRankedSelectionObserved` separately for the command's first selection. The unfiltered worker trace can contain later scans inherited through asynchronous context. In the 2.0.1 Stop, the 7.751 ms `046babdbc6bc117d` scan started after both the response and the first subsequent commit, so it is excluded from the pre-send column. The actual first selection was `99fe39c392a958ba` (3.005 ms); the longest captured pre-send SQL was `6b50b51e67a3a057` (3.155 ms). This correction does not alter the raw archive or its existing wire-latency measurements.

`b…r3` and `b…r4` supply the two baseline repetitions. `c…r2` and `c…r3` supply the two candidate repetitions. The first baseline setup failed at the staging working-directory boundary and the second had no ESM package manifest. Those `b…r1` and `b…r2` attempts offered zero requests. Candidate `c10r1`, `c50r1`, `c100r1` and `c200r1` offered workloads and completed 10/10, 50/50, 100/100 and 185/200 lifecycles respectively. They are not setup failures. The archived evidence does not record a prospective rule for selecting two candidate repetitions, so the report retains the exact original cohort and adds all three candidate repetitions as a sensitivity table, using every offered Start and nearest-rank p95 over all received wire frames.

The `runs` manifest records `c200r1` at 2026-12-15 19:10:18–19:11:27 UTC, `pressure4` at 19:10:19–19:10:28 UTC and `spans3` at 19:10:28–19:10:38 UTC. The first 200-request repetition therefore overlapped both focused cases. Its contribution is explicitly labelled in the sensitivity table and is not treated as an isolated benchmark. Earlier focused launch or fixture failures remain under their original labels. The reported focused outcomes use `pressure4`, `inbound2`, `cancel2`, `activecrash2`, `expiry2`, `origcrash2`, and `spans3`. Ensure `phase`, `scenario` and run labels are read together when comparing early failures with final checks.

The updated trace's lock observer connected as the synthetic app role so it could see that role's wait events. Earlier benchmark lock counts used a separate owner role with restricted visibility. Treat those counts separately. The existing low-severity dependency finding does not affect the latency totals. [minimatch advisory](https://github.com/advisories/GHSA-3924-r96c-gp9w)
