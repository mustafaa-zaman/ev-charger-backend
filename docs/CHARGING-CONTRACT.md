# Charging contract and session lifecycle

This contract governs future charging control. Customer QR resolution and owned persisted session, meter, and lifecycle event history REST reads now exist. Event history exposes status transitions and timestamps while raw event data stays private. Authenticated SSE sends actual stored session and latest meter snapshots when they change, revalidates the access token during polling, and closes at a terminal state or after one minute so clients reconnect. Start/stop endpoints return 503 until approved charger targets and orchestration are available. The current simulator implements the protocol-neutral `ChargerAdapter` boundary; OCPP 1.6J/2.0.1 adapters are not implemented. Current code defines transition rules and a hardware-side simulator harness. The simulator alone does not persist charging sessions.

## Command versus physical evidence

- Authorization checks user, resource, reservation, tariff, capability and funding eligibility. Start uses one request idempotency key. The charging service commits authorization, `PENDING` session, command and outbox record together before dispatch.
- Start and stop idempotency keys have separate action scopes. Store a scoped key in `charger_commands` so the existing `(charging_device_id, idempotency_key)` uniqueness cannot confuse a start retry with a stop retry. A repeated key with a different session, port or transaction ID is rejected.
- `start()` and `stop()` return `ACCEPTED`, `REJECTED` or `UNSUPPORTED` for the command. `ACCEPTED` means the charger accepted the request; it does not prove energy flow or transaction completion.
- A matching `TRANSACTION_STARTED` event moves `START_REQUESTED` to `CHARGING`. `METER_READING` updates metering evidence while the session stays active. A matching `TRANSACTION_ENDED` event moves `CHARGING` or `STOP_REQUESTED` to `COMPLETED`.
- Timeouts, disconnects and unconfirmed physical faults keep the active state and require reconciliation. A confirmed physical failure can move it to `FAILED`. Payment failure does not change a physically completed session.
- Every normalized event carries device/EVSE/connector identity, session ID, event key, occurrence time and protocol transaction ID where applicable. The charging service must authenticate the device, correlate these IDs, deduplicate events, validate meter units/monotonicity, and write session state plus evidence atomically under a row lock.
- Pause/resume is capability gated. Neither current simulator capabilities nor an unverified physical charger advertises it. No customer control should be exposed before adapter and hardware support are verified.

| Current state | Input | Next state |
| --- | --- | --- |
| PENDING | start requested | START_REQUESTED |
| START_REQUESTED | command ACK | START_REQUESTED |
| START_REQUESTED | transaction started | CHARGING |
| CHARGING | stop requested | STOP_REQUESTED |
| STOP_REQUESTED | command ACK | STOP_REQUESTED |
| CHARGING or STOP_REQUESTED | transaction ended | COMPLETED |
| Active state | timeout/unconfirmed fault | unchanged; reconcile |

The simulator has explicit `begin`, `meter`, `finish`, `fault` and online/offline controls. A start or stop acknowledgement does not emit physical proof. Test mode must never call a real payment gateway or hardware. Future charging orchestration must persist simulator evidence through the same path as normalized OCPP evidence. No simulator device allowlist or extra environment configuration was added in this stage.

OCA's [OCPP 1.6/2.0.1 message mapping](https://openchargealliance.org/wp-content/uploads/2024/01/ocpp_and_filling_stations-v1_0.pdf) maps 1.6 `RemoteStartTransaction`, `StartTransaction`, `MeterValues`, `StopTransaction` to the corresponding 2.0.1 request and `TransactionEvent` flow. Adapters translate these wire messages into this contract; protocol message names never enter the customer API.
