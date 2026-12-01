-- Distributed charger ownership: one active WSS node per physical device.
-- Epoch is monotonically increasing and prevents ABA / stale release.
-- This table is internal only: the runtime app role has narrowly scoped DML.
CREATE TABLE IF NOT EXISTS ocpp_connection_leases (
  charging_device_id uuid PRIMARY KEY REFERENCES charging_devices(id) ON DELETE CASCADE,
  owner_id uuid NOT NULL,
  epoch bigint NOT NULL DEFAULT 1 CHECK (epoch > 0),
  expires_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_ocpp_connection_leases_expiry
  ON ocpp_connection_leases(expires_at);
GRANT SELECT, INSERT, UPDATE, DELETE ON ocpp_connection_leases TO ev_charger_app;
-- No customer RLS policies; service-only table never exposed via public API.
