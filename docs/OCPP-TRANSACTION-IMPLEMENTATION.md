# OCPP transaction evidence normalization — in progress

This branch adds a **pure, side-effect-free normalization foundation** for OCPP 1.6J MeterValues and OCPP 2.0.1 TransactionEvent.

- Extracts cumulative `Energy.Active.Import.Register` values into integral Wh without floating-point rounding.
- Preserves protocol transaction identity, EVSE/connector references (where available), OCPP 2.0.1 sequence number, and reported sample timestamps.
- Rejects invalid connector IDs, unsupported energy units/multipliers, malformed readings, and ambiguous cumulative samples.
- Must be used **after** the existing protocol-specific AJV frame validation, not instead of it.
- Requires authenticated device-to-connector mapping, durable session correlation, deduplication, ordering, transactional persistence, physical outcome proof and reconciliation before connecting it to customer APIs.
- This code does **not** enable charging, persist events, send commands, or settle payments. Existing 503 safety gates are unchanged.

For now run the isolated regression check using `node --import tsx --test tests/ocpp-transaction-evidence.test.ts`. Full gateway/database integration tests and CI are required before merge.

## Safe continuation order

1. Implement 1.6J Authorize/StartTransaction/StopTransaction and 2.0.1 Authorize/TransactionEvent dispatch with strict schema validation and device authorization.
2. Correlate protocol transaction IDs to sessions and canonical physical ports under database locks. Persist deduplicated, ordered evidence and state changes atomically.
3. Add durable command/outbox orchestration and capability/authorization gates before activating remote start/stop.
4. Validate the full session lifecycle in the isolated simulator and then a known hardware compatibility matrix.
5. Integrate verified payments, tariff snapshots, invoicing and reconciliation without coupling financial status to physical session completion.
6. Validate production WSS hosting, long-lived connections, secrets, deployments and failure recovery. Do not treat a regular successful HTTP deployment as evidence the persistent OCPP gateway is production-ready.
