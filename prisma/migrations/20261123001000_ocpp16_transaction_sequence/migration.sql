-- OCPP 1.6 StartTransactionResponse requires a durable integer transaction ID.
-- No cycling: exhaustion must fail safely rather than accidentally reuse an ID.
CREATE SEQUENCE IF NOT EXISTS ocpp16_transaction_id_seq
  AS INTEGER START WITH 1 INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 NO CYCLE;

CREATE SEQUENCE IF NOT EXISTS ocpp201_remote_start_id_seq
  AS INTEGER START WITH 1 INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 NO CYCLE;

-- Prevent accidental assignment of the same device + protocol transaction ID
-- to two different sessions; already indexed in the initial schema, but the
-- counter must remain globally unique over the lifetime of this installation.
DO $ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ev_charger_app') THEN
    GRANT USAGE, SELECT ON SEQUENCE ocpp16_transaction_id_seq TO ev_charger_app;
    GRANT USAGE, SELECT ON SEQUENCE ocpp201_remote_start_id_seq TO ev_charger_app;
  END IF;
END $;
