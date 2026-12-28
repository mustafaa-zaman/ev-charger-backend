CREATE INDEX ix_charger_events_device_action_message
  ON charger_events (charging_device_id, action, message_id);
