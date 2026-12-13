-- Direct invoice checkouts need a durable, owner-bound invoice identity.
-- Existing pre-invoice intents and wallet top-ups keep invoice_id NULL.
ALTER TABLE payment_intents ADD COLUMN invoice_id uuid;
ALTER TABLE payment_intents ADD CONSTRAINT payment_intents_invoice_owner_fk
  FOREIGN KEY (invoice_id,user_id,currency)
  REFERENCES invoices(id,user_id,currency) ON DELETE RESTRICT;
CREATE INDEX payment_intents_invoice_idx ON payment_intents(invoice_id);

-- Only one unresolved provider checkout may reserve an invoice at a time.
CREATE UNIQUE INDEX payment_intents_invoice_unresolved_uq ON payment_intents(invoice_id)
  WHERE invoice_id IS NOT NULL AND
    status IN ('PENDING','AUTHORIZED','RECONCILIATION_REQUIRED');

CREATE FUNCTION ev_payment_intent_invoice_match() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE source invoices%ROWTYPE;
BEGIN
  IF NEW.invoice_id IS NULL THEN RETURN NEW; END IF;
  IF NEW.purpose NOT IN ('CHARGING','RESERVATION') THEN
    RAISE EXCEPTION 'only business intents may reference invoices';
  END IF;
  SELECT * INTO source FROM invoices WHERE id=NEW.invoice_id;
  IF NOT FOUND OR source.user_id<>NEW.user_id OR source.currency<>NEW.currency
    OR source.organization_id<>NEW.organization_id
    OR source.charging_session_id IS DISTINCT FROM NEW.charging_session_id
    OR source.reservation_id IS DISTINCT FROM NEW.reservation_id THEN
    RAISE EXCEPTION 'payment intent invoice source mismatch';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payment_intent_invoice_match BEFORE INSERT OR UPDATE OF
  invoice_id,user_id,currency,organization_id,charging_session_id,reservation_id,purpose
  ON payment_intents FOR EACH ROW EXECUTE FUNCTION ev_payment_intent_invoice_match();

-- Invoice due calculations must include all credit notes. The prior trusted
-- platform policy only exposed reservation credit notes, hiding charging
-- credits from both direct provider and wallet settlement services.
CREATE POLICY credit_notes_platform_finance_select ON credit_notes FOR SELECT
  USING (current_setting('app.is_platform_admin', true) = 'true');

-- The signed webhook receipt is durable before acknowledgement. A bounded
-- lease and scheduled retry let any backend instance resume after a crash.
ALTER TABLE payment_webhook_events
  ADD COLUMN next_attempt_at timestamptz(6) NOT NULL DEFAULT now(),
  ADD COLUMN processing_lease_until timestamptz(6),
  ADD COLUMN attempt_count integer NOT NULL DEFAULT 0,
  ADD COLUMN last_error_code varchar(80),
  ADD CONSTRAINT payment_webhook_attempt_count_ck CHECK (attempt_count >= 0);
CREATE INDEX payment_webhook_due_idx ON payment_webhook_events(next_attempt_at,id)
  WHERE processing_status <> 'PROCESSED';

-- A provider may capture a second attempt on one order after the first was
-- funded. Preserve immediate rejection: excess captured money is valid only
-- after a matching immutable unallocated liability exists in the same
-- transaction. Keep payment-attempt identity immutable.
CREATE OR REPLACE FUNCTION ev_payment_intent_capture_cap() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE intent_amount NUMERIC(20,6);
DECLARE already_captured NUMERIC(20,6);
DECLARE unallocated NUMERIC(20,6);
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.payment_intent_id IS DISTINCT FROM OLD.payment_intent_id
      OR NEW.user_id IS DISTINCT FROM OLD.user_id
      OR NEW.currency IS DISTINCT FROM OLD.currency) THEN
    RAISE EXCEPTION 'payment attempt identity is immutable';
  END IF;
  SELECT amount INTO intent_amount FROM payment_intents
    WHERE id=NEW.payment_intent_id FOR UPDATE;
  SELECT COALESCE(SUM(amount_captured),0) INTO already_captured FROM payments
    WHERE payment_intent_id=NEW.payment_intent_id AND id<>NEW.id;
  SELECT COALESCE(SUM(e.credit_amount-e.debit_amount),0) INTO unallocated
    FROM financial_ledger_entries e JOIN payments p ON p.id=e.payment_id
    WHERE p.payment_intent_id=NEW.payment_intent_id
      AND e.account_code='CUSTOMER_PAYMENT_UNALLOCATED';
  IF already_captured+NEW.amount_captured>intent_amount+unallocated OR
    unallocated>already_captured+NEW.amount_captured THEN
    RAISE EXCEPTION 'captured attempts exceed allocated intent and unallocated liability';
  END IF;
  RETURN NEW;
END $$;
