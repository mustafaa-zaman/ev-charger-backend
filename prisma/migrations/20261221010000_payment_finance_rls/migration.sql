-- Payment writes require the dedicated trusted payment transaction context.
-- Customer read policies and every existing financial guard remain in force.
CREATE POLICY wallets_payment_internal_select ON wallets FOR SELECT
  USING (current_setting('app.payment_writer', true) = 'true');
CREATE POLICY wallets_payment_internal_insert ON wallets FOR INSERT
  WITH CHECK (current_setting('app.payment_writer', true) = 'true');
CREATE POLICY wallets_payment_internal_update ON wallets FOR UPDATE
  USING (current_setting('app.payment_writer', true) = 'true')
  WITH CHECK (current_setting('app.payment_writer', true) = 'true');

CREATE POLICY payments_payment_internal_insert ON payments FOR INSERT
  WITH CHECK (current_setting('app.payment_writer', true) = 'true');
CREATE POLICY payments_payment_internal_update ON payments FOR UPDATE
  USING (current_setting('app.payment_writer', true) = 'true')
  WITH CHECK (current_setting('app.payment_writer', true) = 'true');

CREATE POLICY wallet_transactions_payment_internal_insert ON wallet_transactions FOR INSERT
  WITH CHECK (current_setting('app.payment_writer', true) = 'true');
-- The settlement trigger selects the source wallet debit FOR UPDATE.
CREATE POLICY wallet_transactions_payment_internal_update ON wallet_transactions FOR UPDATE
  USING (current_setting('app.payment_writer', true) = 'true')
  WITH CHECK (false);
CREATE POLICY invoice_settlements_payment_internal_insert ON invoice_settlements FOR INSERT
  WITH CHECK (current_setting('app.payment_writer', true) = 'true');
