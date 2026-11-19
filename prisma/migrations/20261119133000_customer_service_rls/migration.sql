-- Customer support and reviews use ownership policies; public reviews are
-- visible only after moderation and only for eligible public stations.
ALTER TABLE station_reviews ENABLE ROW LEVEL SECURITY;
CREATE POLICY reviews_public_select ON station_reviews FOR SELECT USING (
  status='PUBLISHED' AND ev_public_station_visible(station_id));
CREATE POLICY reviews_own_select ON station_reviews FOR SELECT USING (
  user_id=NULLIF(current_setting('app.user_id', true), '')::uuid);
CREATE POLICY reviews_own_insert ON station_reviews FOR INSERT WITH CHECK (
  user_id=NULLIF(current_setting('app.user_id', true), '')::uuid
  AND status='PENDING' AND ev_public_station_visible(station_id));
CREATE POLICY reviews_own_update ON station_reviews FOR UPDATE USING (
  user_id=NULLIF(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id=NULLIF(current_setting('app.user_id', true), '')::uuid AND status='PENDING');
CREATE POLICY reviews_own_delete ON station_reviews FOR DELETE USING (
  user_id=NULLIF(current_setting('app.user_id', true), '')::uuid);

CREATE POLICY support_tickets_customer_insert ON support_tickets FOR INSERT WITH CHECK (
  user_id=NULLIF(current_setting('app.user_id', true), '')::uuid
  AND status='OPEN' AND assigned_to_user_id IS NULL);

ALTER TABLE support_messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY support_messages_customer_select ON support_messages FOR SELECT USING (
  NOT is_internal AND EXISTS (SELECT 1 FROM support_tickets t WHERE t.id=ticket_id
    AND t.user_id=NULLIF(current_setting('app.user_id', true), '')::uuid));
CREATE POLICY support_messages_customer_insert ON support_messages FOR INSERT WITH CHECK (
  NOT is_internal AND sender_user_id=NULLIF(current_setting('app.user_id', true), '')::uuid
  AND EXISTS (SELECT 1 FROM support_tickets t WHERE t.id=ticket_id
    AND t.user_id=NULLIF(current_setting('app.user_id', true), '')::uuid));

CREATE INDEX support_tickets_user_created_idx ON support_tickets (user_id, created_at DESC);
CREATE INDEX reviews_station_status_created_idx ON station_reviews (station_id, status, created_at DESC);
CREATE UNIQUE INDEX reviews_session_user_uq ON station_reviews (charging_session_id, user_id)
  WHERE charging_session_id IS NOT NULL;
