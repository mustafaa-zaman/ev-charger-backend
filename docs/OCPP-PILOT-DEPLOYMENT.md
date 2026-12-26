# OCPP deferred-billing deployment and acceptance

Apply this guide to each country-specific VPS, backend and database independently. The same codebase uses that country's configured currency, tax, timezone and supported payment provider. The customer frontend is a Next.js PWA; no cross-country database or routing is assumed.

This is a **safety-gated staged rollout**, not production certification. The existing wallet, provider checkout, invoice and settlement architecture remains unchanged. Charging consumption accrues as an unpaid invoice in the user's wallet/account; payment activation is a separate acceptance step. No fake provider capture or wallet top-up occurs.

## Deployment

Build with `docker build -f Dockerfile.ocpp -t ev-ocpp:deferred .`. Run on persistent hosts with Node 22, Postgres/PostGIS migrations applied separately by a privileged migration role, read-only TLS certificate mounts (readable by UID 1000), secrets from a secure environment store, and an authenticated WSS URL dedicated to charger connections. Do **not** use Vercel functions to host persistent OCPP sockets.

Required production environment:
- `NODE_ENV=production`, `HOST=0.0.0.0`, `PORT=3000`, `DATABASE_URL`
- `TRUSTED_PROXY_CIDRS` is optional. Set it to a comma-separated list of the reverse proxy's IP addresses or CIDRs only when the API is reached through that proxy. Leave it empty for direct connections. The proxy must replace incoming `X-Forwarded-For` with the real client address; never trust a public network range.
- `TLS_CERT_PATH`, `TLS_KEY_PATH` pointing to readable files inside the container
- `AUTH_SIGNING_KEY_BASE64`, `OTP_HASH_KEY_BASE64` and any auth service credentials
- `OCPP_COMMAND_KEY_BASE64`: independently generated 32-byte random AES-GCM key encoded as base64. Rotate only with a command-reconciliation plan (old encrypted pending envelopes cannot be decrypted with a new key).
- PostgreSQL charger connection leases fence owners across gateway replicas; worker commands route only to the node holding the local boot-accepted connection. Clients retry connections after lease expiry. The worker verifies the lease schema at startup.
- `OCPP_COMMAND_WORKER_ENABLED=true` only after hardware and billing acceptance. The existing flag is validated as `true` or `false` at startup and defaults to `false`; validation does not activate the worker. Configure an active tariff, organization override or applicable platform country/currency rate before customer charging; missing pricing rejects starts. Configure and verify the effective tax rate and inclusive setting before billing; 0% requires a zero setting.
- Worker maintenance deletes only processed Heartbeat, StatusNotification, ControllerStatus and BootNotification evidence older than 10 days in small batches. The latest accepted Boot and ControllerStatus per charger remain; pending, transaction, meter and late-start evidence remain available for reconciliation.
- Each charger must have protocol security profile 2, a recent heartbeat, current connector status evidence received after its latest connection, active organization/station, and verified `remoteStart` and `remoteStop` capabilities. OCPP 1.6J permits the selected connector in PREPARING for cable-first remote start; controller-level faults or unavailability block new starts. OCPP 2.0.1 Occupied remains UNKNOWN and is not sufficient to authorize a start. No `freeCharging` capability is required or inferred. This is deferred paid charging, not free energy.

## Acceptance matrix (actual hardware required)

1. OCPP 1.6J and 2.0.1 connect with TLS, charger authentication, BootNotification, Heartbeat, StatusNotification, Authorize.
2. Customer starts only on a fresh eligible connector with verified capabilities; OCPP 1.6J cable-first PREPARING is supported on the selected connector. Verify 403/409/503 for wrong owner, busy EVSE or unapproved charger. Start command ACK must leave `START_REQUESTED` until physical start evidence. For OCPP 2.0.1 Occupied, confirm the charger's TxStartPoint, TxStopPoint and authorization configuration during supervised testing; Occupied alone does not authorize a new session.
3. Charger emits StartTransaction / TransactionEvent Started, monotonic cumulative Wh MeterValues, and StopTransaction / TransactionEvent Ended. Verify only matching device, EVSE, port, token and transaction ID can mutate the owned session.
4. Verify remote stop idempotency and that `STOP_REQUESTED` only becomes `COMPLETED` after physical stop evidence.
5. Disconnect and reconnect during command ACK, before physical start, during energy transfer and after stop. Unknown outcomes must produce reconciliation events, with **no blind command replay**.
6. Simulate wrong token, expired token, two users racing on the same EVSE, remote-start rejection, invalid/late meter values, charger reboot and backend restart.
7. Confirm API never returns raw charger idTag or AES-GCM encrypted envelope, logged sensitive token values, or another customer's charging history.
8. Verify physical emergency stop is independent of software, electrical protections, and site operator procedures before energizing real hardware.

## Unsupported / separate engineering

PostgreSQL ownership leases enable multiple WSS gateway nodes with per-charger fencing. Multi-node reconnect behavior requires a multi-process integration test; cross-node physical command delivery relies on reconnecting chargers to an eligible node and can be delayed until ownership changes. Charger-specific firmware quirks and operational commissioning still require actual hardware testing. A passing CI run validates a simulator, not the electrical field test.

This flow is not free charging. Keep customer debt and existing spendable wallet balance separate; do not enable real card capture until a verified provider is integrated. Operator controls and emergency procedures supersede backend commands.

## Multi-instance production software behavior (PostgreSQL ownership)

The gateway uses `ocpp_connection_leases` (schema migration
`20261123003000_ocpp_connection_leases`). Each physical charger gets a
durable, expiring ownership epoch. Two replicas cannot simultaneously claim
the same live charger: a second WebSocket is rejected with close code 1013.
Every acquired connection gets a new fencing epoch, even if the previous
lease row was released or reaped.
The owner renews every 10 seconds against a 30-second lease. Every charger
message validates ownership; durable worker commands also verify the current
lease immediately before sending. Expired owners are reaped without clearing
a newer owner's CONNECTED device projection.

The load balancer may distribute new connections across persistent WSS nodes,
but it must preserve each open WebSocket. Failed/denied connections must retry
with jitter after the lease expiry; avoid fast reconnect loops. Commands are
picked up by the worker on the node holding the boot-accepted charger socket.
A crashed node's SENDING/UNKNOWN physical commands are **never replayed**
without new physical evidence. Each node needs access to the same Postgres,
same command encryption key and identical charger authentication secrets.

## Recovery and monitoring

The worker processes bounded pending-command batches, idempotently issues missing charging invoices from completed physical sessions, and runs a physical-reconciliation scan. A `START_REQUESTED` session can automatically
become FAILED and its temporary token revoked **only when every persisted
REMOTE_START command is provably never sent**, with no physical start event.
All unknown post-send outcomes, charging disconnects, and missing stop
confirmations remain under manual/device-side reconciliation and must not be
automatically marked COMPLETED or FAILED.

`GET /api/v1/admin/ocpp/operations` is restricted by the platform
SUPER_ADMIN guard. It reports active/expired gateway leases, pending/unknown
commands, reconciliation backlog and active physical sessions without
exposing raw charger credentials. The worker emits structured JSON-style
Nest logger summaries once per minute, warning when any unresolved or expired
counter is nonzero. Configure your log pipeline to page operators on repeated
warnings, high UNKNOWN counts or accumulating reconciliation events.
This repository does not provision an external observability vendor or
automatic on-call paging.

## Synthetic checks versus field acceptance

CI runs real PostgreSQL contention tests with independent lease service
instances, stale-owner release checks, expiry cleanup, simultaneous claims,
and a second NestJS gateway competing for a live OCPP WebSocket. These
checks establish the implemented software invariants, **not** an
end-to-end staging cluster deployment or charger hardware acceptance.
Hardware-specific timeout, failover and power-control certifications remain
site/operator tasks.
