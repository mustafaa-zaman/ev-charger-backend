-- Customer read paths keep sensitive financial records user-scoped at the
-- database boundary. Mutations remain with verified internal workflows.
ALTER TABLE wallets ENABLE ROW LEVEL SECURITY;
CREATE POLICY wallets_customer_select ON wallets FOR SELECT
  USING (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE wallet_transactions ENABLE ROW LEVEL SECURITY;
CREATE POLICY wallet_transactions_customer_select ON wallet_transactions FOR SELECT
  USING (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE payment_methods ENABLE ROW LEVEL SECURITY;
CREATE POLICY payment_methods_customer_select ON payment_methods FOR SELECT
  USING (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE payments ENABLE ROW LEVEL SECURITY;
CREATE POLICY payments_customer_select ON payments FOR SELECT
  USING (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE invoice_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY invoice_items_customer_select ON invoice_items FOR SELECT USING (
  EXISTS (SELECT 1 FROM invoices i WHERE i.id=invoice_id
    AND i.user_id=NULLIF(current_setting('app.user_id', true), '')::uuid));

ALTER TABLE invoice_settlements ENABLE ROW LEVEL SECURITY;
CREATE POLICY invoice_settlements_customer_select ON invoice_settlements FOR SELECT
  USING (user_id=NULLIF(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE credit_notes ENABLE ROW LEVEL SECURITY;
CREATE POLICY credit_notes_customer_select ON credit_notes FOR SELECT USING (
  EXISTS (SELECT 1 FROM invoices i WHERE i.id=invoice_id
    AND i.user_id=NULLIF(current_setting('app.user_id', true), '')::uuid));

CREATE INDEX wallet_transactions_user_created_idx ON wallet_transactions (user_id, created_at DESC);
CREATE INDEX payments_user_created_idx ON payments (user_id, created_at DESC);
