# OCPP non-billable pilot deployment and acceptance

This is a **safety-gated pilot**, not production approval. No payment, wallet, settlement, or invoice is created by the pilot start path. Any commercial paid charging requires its own authorization and commercial contract; never mark a paid site as free.

## Deployment

Build with `docker build -f Dockerfile.ocpp -t ev-ocpp:pilot .`. Run on persistent hosts with Node 22, Postgres/PostGIS migrations applied separately by a privileged migration role, read-only TLS certificate mounts (readable by UID 1000), secrets from a secure environment store, and an authenticated WSS URL dedicated to charger connections. Do **not** use Vercel functions to host persistent OCPP sockets.

Required production environment:
- `NODE_ENV=production`, `HOST=0.0.0.0`, `PORT=3000`, `DATABASE_URL`
- `TLS_CERT_PATH`, `TLS_KEY_PATH` pointing to readable files inside the container
- `AUTH_SIGNING_KEY_BASE64`, `OTP_HASH_KEY_BASE64` and any auth service credentials
- `OCPP_COMMAND_KEY_BASE64`: independently generated 32-byte random AES-GCM key encoded as base64. Rotate only with a command-reconciliation plan (old encrypted pending envelopes cannot be decrypted with a new key).
- `OCPP_SINGLE_INSTANCE_GATEWAY_ACK=true` and `OCPP_PERSISTENT_RUNTIME_ACK=true` **only after** the operator verifies database-fenced ownership per charger and persistent runtime. PostgreSQL charger connection leases fence owners across gateway replicas; worker commands route only to the node holding the local boot-accepted connection. Clients retry connections after lease expiry.
- `OCPP_COMMAND_WORKER_ENABLED=true`, `OCPP_CUSTOMER_START_ENABLED=true`, `OCPP_CUSTOMER_STOP_ENABLED=true`, `OCPP_NON_BILLABLE_PILOT_ENABLED=true` only in an explicitly operator-approved free pilot.
- Each charger must have protocol security profile 2, a recent heartbeat, active organization/station, verified `remoteStart`, `remoteStop`, and `freeCharging` charger capabilities, and an AVAILABLE connector/EVSE. The `freeCharging` capability is **not** a generic firmware capability—it is an operator assertion that the site is non-billable, legally permitted to offer free energy, and has authorized electrical supervision.

## Acceptance matrix (actual hardware required)

1. OCPP 1.6J and 2.0.1 connect with TLS, charger authentication, BootNotification, Heartbeat, StatusNotification, Authorize.
2. Customer starts only on AVAILABLE connector with verified capabilities; 403/409/503 for wrong owner, occupied EVSE or unapproved charger. Start command ACK must leave `START_REQUESTED` until physical start evidence.
3. Charger emits StartTransaction / TransactionEvent Started, monotonic cumulative Wh MeterValues, and StopTransaction / TransactionEvent Ended. Verify only matching device, EVSE, port, token and transaction ID can mutate the owned session.
4. Verify remote stop idempotency and that `STOP_REQUESTED` only becomes `COMPLETED` after physical stop evidence.
5. Disconnect and reconnect during command ACK, before physical start, during energy transfer and after stop. Unknown outcomes must produce reconciliation events, with **no blind command replay**.
6. Simulate wrong token, expired token, two users racing on the same EVSE, remote-start rejection, invalid/late meter values, charger reboot and backend restart.
7. Confirm API never returns raw charger idTag or AES-GCM encrypted envelope, logged sensitive token values, or another customer's charging history.
8. Verify physical emergency stop is independent of software, electrical protections, and site operator procedures before energizing real hardware.

## Unsupported / separate engineering

PostgreSQL ownership leases enable multiple WSS gateway nodes with per-charger fencing. Multi-node reconnect behavior requires a multi-process integration test; cross-node physical command delivery relies on reconnecting chargers to an eligible node and can be delayed until ownership changes. Charger-specific firmware quirks and operational commissioning still require actual hardware testing. A passing CI run validates a simulator, not the electrical field test.

Do not enable free-pilot mode on a production paid charger. Operator controls and emergency procedures supersede backend commands.
