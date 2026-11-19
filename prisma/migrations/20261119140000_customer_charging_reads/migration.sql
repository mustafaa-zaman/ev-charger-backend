-- Customer-visible charging evidence is read-only and bound to the owner's
-- session. Physical state changes remain unavailable without a configured
-- charger integration or approved simulator target.
CREATE POLICY qr_codes_public_resolve ON qr_codes FOR SELECT USING (
  status='ACTIVE' AND revoked_at IS NULL AND ev_public_station_visible(station_id));
CREATE POLICY meter_values_customer_select ON meter_values FOR SELECT USING (
  EXISTS (SELECT 1 FROM charging_sessions s WHERE s.id=charging_session_id
    AND s.user_id=NULLIF(current_setting('app.user_id', true), '')::uuid));
CREATE POLICY charging_session_events_customer_select ON charging_session_events FOR SELECT USING (
  EXISTS (SELECT 1 FROM charging_sessions s WHERE s.id=charging_session_id
    AND s.user_id=NULLIF(current_setting('app.user_id', true), '')::uuid));
CREATE POLICY session_tariff_snapshots_customer_select ON session_tariff_snapshots FOR SELECT USING (
  EXISTS (SELECT 1 FROM charging_sessions s WHERE s.id=charging_session_id
    AND s.user_id=NULLIF(current_setting('app.user_id', true), '')::uuid));
CREATE INDEX charging_sessions_user_created_idx ON charging_sessions (user_id, created_at DESC);
