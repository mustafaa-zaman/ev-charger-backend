-- Per-device/transaction OCPP 2.0.1 sequence state. Metadata only;
-- raw credential-bearing frames stay in protected charger_events.
CREATE TABLE ocpp201_transaction_sequences (
  charging_device_id uuid NOT NULL REFERENCES charging_devices(id) ON DELETE CASCADE,
  transaction_id varchar(150) NOT NULL,
  last_seq_no integer NOT NULL CHECK (last_seq_no >= 0),
  last_payload_hash char(64) NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(charging_device_id,transaction_id)
);
GRANT SELECT, INSERT, UPDATE ON ocpp201_transaction_sequences TO ev_charger_app;
