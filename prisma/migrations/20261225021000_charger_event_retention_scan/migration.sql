-- Keep the 10-day cleanup bounded by receipt time without indexing financial evidence.
CREATE INDEX ix_charger_events_retention_received
  ON charger_events (received_at, id)
  WHERE processing_status='PROCESSED' AND direction='IN'
    AND action IN ('Heartbeat','StatusNotification','ControllerStatus','BootNotification');
