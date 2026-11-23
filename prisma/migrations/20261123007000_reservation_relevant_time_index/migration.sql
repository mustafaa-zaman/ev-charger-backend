-- Targeted customer charging and QR reservation eligibility:
-- restrict lookups to one EVSE, actionable statuses and a timestamp interval.
-- Existing exclusion constraint for confirmed reservations remains unchanged.
-- This is an index on the EXISTING reservations table; no new tables.
CREATE INDEX ix_reservations_evse_relevant_time
  ON reservations(evse_id,starts_at,ends_at)
  WHERE status IN ('PENDING','CONFIRMED','ACTIVE');
