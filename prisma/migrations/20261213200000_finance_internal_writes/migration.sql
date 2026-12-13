-- Existing finance reads remain customer scoped. Mutations are available only
-- to the trusted internal transaction path after its own ownership checks.
CREATE POLICY wallets_internal_select ON wallets FOR SELECT
  USING (current_setting('app.is_platform_admin',true)='true');
CREATE POLICY wallets_internal_insert ON wallets FOR INSERT
  WITH CHECK (current_setting('app.is_platform_admin',true)='true');
CREATE POLICY wallets_internal_update ON wallets FOR UPDATE
  USING (current_setting('app.is_platform_admin',true)='true')
  WITH CHECK (current_setting('app.is_platform_admin',true)='true');

CREATE POLICY wallet_transactions_internal_insert ON wallet_transactions FOR INSERT
  WITH CHECK (current_setting('app.is_platform_admin',true)='true');
CREATE POLICY payments_internal_insert ON payments FOR INSERT
  WITH CHECK (current_setting('app.is_platform_admin',true)='true');
CREATE POLICY payments_internal_update ON payments FOR UPDATE
  USING (current_setting('app.is_platform_admin',true)='true')
  WITH CHECK (current_setting('app.is_platform_admin',true)='true');
CREATE POLICY invoice_settlements_internal_insert ON invoice_settlements FOR INSERT
  WITH CHECK (current_setting('app.is_platform_admin',true)='true');

ALTER TABLE payment_webhook_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY payment_webhook_events_internal_select ON payment_webhook_events FOR SELECT
  USING (current_setting('app.is_platform_admin',true)='true');
CREATE POLICY payment_webhook_events_internal_insert ON payment_webhook_events FOR INSERT
  WITH CHECK (current_setting('app.is_platform_admin',true)='true');
CREATE POLICY payment_webhook_events_internal_update ON payment_webhook_events FOR UPDATE
  USING (current_setting('app.is_platform_admin',true)='true')
  WITH CHECK (current_setting('app.is_platform_admin',true)='true');
