-- Trusted reservation adjustments need to read the posted wallet movement
-- under the dedicated transaction-local payment writer flag. Customer reads
-- remain owner-only when that flag is absent.
CREATE POLICY wallet_transactions_payment_internal_select
  ON wallet_transactions FOR SELECT
  USING (current_setting('app.payment_writer', true) = 'true');
