-- Platform finance oversight is read-only. The API grants this context only
-- after checking an active, explicit SUPER_ADMIN platform role in one transaction.
CREATE POLICY payments_platform_admin_select ON payments FOR SELECT
  USING (current_setting('app.is_platform_admin', true) = 'true');
CREATE POLICY wallet_transactions_platform_admin_select ON wallet_transactions FOR SELECT
  USING (current_setting('app.is_platform_admin', true) = 'true');
CREATE POLICY invoice_settlements_platform_admin_select ON invoice_settlements FOR SELECT
  USING (current_setting('app.is_platform_admin', true) = 'true');

-- Moderation and support operations are restricted to the verified platform
-- context. Customer ownership and public-review policies remain unchanged.
CREATE POLICY station_reviews_platform_admin_select ON station_reviews FOR SELECT
  USING (current_setting('app.is_platform_admin', true) = 'true');
CREATE POLICY station_reviews_platform_admin_update ON station_reviews FOR UPDATE
  USING (current_setting('app.is_platform_admin', true) = 'true')
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true');
CREATE POLICY support_messages_platform_admin_select ON support_messages FOR SELECT
  USING (current_setting('app.is_platform_admin', true) = 'true');
CREATE POLICY support_messages_platform_admin_insert ON support_messages FOR INSERT
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true');
