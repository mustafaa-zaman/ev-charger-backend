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
