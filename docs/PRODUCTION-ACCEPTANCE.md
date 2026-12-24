# EV charging production acceptance — locked architecture (2026-11-23)

Apply acceptance checks to each country-specific VPS, backend and database independently. The same codebase uses that country's configured currency, tax, timezone and supported payment provider. The customer frontend is a Next.js PWA. Historical invoices and captured tax snapshots stay unchanged when settings change.

## Release decision: NOT PRODUCTION READY

This document is an executable acceptance checklist, **not** a claim that
a production deployment or charger certification occurred. The PR is draft,
must be reviewed/merged manually, and must not be deployed automatically.

## Architecture and finance — preserve
- [x] NestJS, Prisma, existing PostgreSQL wallet, invoices, payments, settlements,
  refunds, financial ledger and tax rule models retained. No new financial tables.
- [x] Customer authorization, tariff snapshot, encrypted command and outbox
  persisted atomically. Session transitions PENDING → START_REQUESTED in
  the same transaction; charger ACK never creates CHARGING.
- [x] Cumulative Wh is based only on signed/authenticated charger connection
  and monotonic physical transaction evidence; simulated source is test-only.
- [x] Invoice issuance is idempotent. Incomplete physical meters leave
  the completed charging session **unbilled and unsettled**.
- [x] An existing meterValue context with an authenticated transaction-linked
  raw event can recover an explicitly labeled Transaction.Begin/End register.
  The reconciler never substitutes last periodic readings or estimates kWh.
  Worker runs meter recovery before invoice accrual. Operator operations metrics
  include `completedUnbilledMeterSessions`.
- [x] Wallet `outstandingBills` lists payable customer invoice debt while
  `balance_cached` remains an independent spendable monetary balance.
- [x] Effective organization/platform tax rate and inclusive setting are captured
  for billing; tariff assignment or configurable fallback rate remains in the
  organization's currency. Zero tax is an explicit configuration value.

## Software acceptance — gated by latest CI
- [x] Local disposable PostGIS regression: 1.6J/2.0.1 replay, UNKNOWN start,
  out-of-order and late transaction evidence, boundary meters, multiplier,
  reservation physical activation and recovery. See the [12-finding audit](OCPP-REFERENCE-COVERAGE.md#final-audit-of-pr-6-transaction-handling).
- [ ] Latest PR head CI green (typecheck, lint, build, schema, Postgres migrations)
- [ ] Clear every applicable route in `SECURITY-TEST-MATRIX.md` with authenticated
  ownership, adverse input and rejected-write database integrity evidence.
- [ ] Synthetic customer route security and private/cross-tenant denial
- [ ] Authenticated 1.6J & 2.0.1 Boot, status, authorize, metering, remote start/stop
- [ ] 2.0.1 transaction Updated missing EVSE/connector on multi-port charger:
  device + transaction ID first, optional port cross-check, duplicate/reconnect
- [ ] Meterless Started and Ended; late explicit Begin/End context; missing
  one boundary; periodic unverified sample rejected; invoice issued once
- [ ] Rejected start/stop, unknown command outcome and disconnect recovery
- [ ] Two simultaneous starts on one EVSE: only one wins
- [ ] QR lookup → authorized customer start → actual physical start → meters →
  stop → physically confirmed end → invoice → wallet outstanding view.
  The last step needs a *route-level* E2E run and is not yet fully certified by
  the internal service tests.

## WSS deployment acceptance — operator controlled / not performed here
- [ ] Deploy `Dockerfile.ocpp` to dedicated persistent Node 22 hosts behind
  a TCP/WebSocket-capable load balancer. Do NOT run charger WSS on Vercel
  serverless handlers. Do not touch the production deployment in this PR.
- [ ] Configure verified DNS, TLS chain, secure certificates mounted read-only,
  TLS 1.2+ settings, WSS routing, and certificate renewals. Prove rejected
  expired certificates and unauthenticated Basic Auth charger credentials.
- [ ] Isolate per-environment Postgres, secrets, network access and charger
  credentials. Apply migrations through privileged migrations role before rollout.
- [ ] Run two WSS replicas, verify the second node cannot steal a live lease,
  drain/restart owner during an active transaction, test fencing and TTL takeover;
  ensure command worker only sends from current owner and never blindly replays
  UNKNOWN physical commands.
- [ ] Verify OCPP 1.6J & 2.0.1 against the reference simulators' actual CLI
  instances *and* the target model/firmware chargers, including model-specific
  Boot, remote start/stop, offline transaction queue, times, reconnect, optional
  TransactionEvent fields, MeterValues and emergency shutdown.
- [ ] Verify hardware physical protections, cable lock, emergency disconnect,
  RCD/ground fault and local safety signoff before energizing public chargers.

## Billing documents, monitoring, backups — outstanding operator dependencies
- [x] `GET /api/v1/invoices/:id/download` now streams an issued invoice
  as an on-demand PDF rendered from existing immutable database invoice lines,
  issue-time supplier snapshot, totals and tax, authorized to the invoice owner.
  Automated checks validate file signature and foreign-user access denial.
  No object-storage key, fake payment or extra finance table is invented.
- [ ] Reconcile legacy issued invoices without a verified supplier snapshot;
  their downloads return `INVOICE_DOCUMENT_UNAVAILABLE` instead of using mutable
  organization data. Verify any existing overcredited invoices before applying
  the cumulative credit-note cap migration.
- [ ] **Archival, external document delivery and legal compliance remain unverified.**
  Configure private object storage, retention, encrypted archival, email/app
  delivery confirmation, jurisdictional tax invoice fields and retries before
  claiming certified invoice PDF/document fulfillment. On-demand download is
  not proof of archival, email receipt or an externally delivered document.
- [ ] Confirm invoice legal/jurisdictional tax compliance and configured tax
  treatment before live regulated invoicing.
- [ ] Export structured OCPP logs/metrics, wire a monitoring service and
  on-call paging for `completedUnbilledMeterSessions > 0`, sequence gaps,
  UNKNOWN commands, expired leases, expired WSS certificate and invoice retry
  failures; perform test alerts and acknowledgment escalation.
- [ ] Enable PostgreSQL encrypted backups/PITR and protected object-store
  backups; perform isolated end-to-end restore including financial ledger,
  charger sessions, lease recovery and invoice PDFs; record RPO/RTO.
- [ ] Document station/operator debt policy, maximum deferred balance and
  collection/credit decisions before customer-funded commercial operation.
  Deferred charging is *not* evidence of a card hold or a captured payment.

## Evidence to attach to the release approval

### Historical execution incident review

The current PR head has no root `init` file or `node init` package script.
CI rejects their return, runs `npm ci --ignore-scripts`, checks tracked
environment secrets and gates high-severity production dependency advisories.
History shows the obfuscated `init` file and execution hooks were removed in
`d7a088f`; an earlier removal also exists in repository history. Merge commit
`2eb7514` for PR #10 reintroduced the *same Git blobs* for `init` and
`eslint.config.mjs`, added `node init` to package scripts and removed `.env`
ignore patterns. PR #12 restores the trusted files without weakening the CI
guard. Vercel production deployment `dpl_8Ukn8oZrcCuShsawjRxCoFpr7Efg`
for `2eb7514` has a build event showing `npm run build` followed by
`node init && npm run generate && tsc -p tsconfig.build.json`.
The payload was not executed during this review. It references `process.env`,
so production build credential exposure is possible. Available logs do not
prove whether any value was transmitted. Preserve deployment and Git evidence;
the owner must investigate egress and rotate exposed production credentials
through the established secure procedure after containment. Do not rewrite
history or destroy evidence.

The current automated checks and protocol fixture tests do not establish
hardware interoperability, OCA certification, security incident closure or
production readiness.

Capture: exact PR head SHA + GitHub Actions URL; Postgres migration validation;
two-instance WSS logs and TLS scanner output; replay/lease contention results;
target charger make/model/firmware OCPP traces without secrets; accepted safety
tests; PDF download proof + owner authorization; sample invoice/tax validation;
on-call alert test; backup/PITR restore transcript; and responsible operator
signatures. Until these exist, status = **software candidate / production blocked**.
