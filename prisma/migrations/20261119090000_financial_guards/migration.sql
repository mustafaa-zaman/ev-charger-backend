-- A captured payment may fund an invoice only while its unrefunded balance remains.
-- Refunds against allocated money require an explicit credit/reversal workflow first.
CREATE OR REPLACE FUNCTION ev_invoice_settlement_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE inv invoices%ROWTYPE;
DECLARE source_amount NUMERIC(20,6);
DECLARE used_amount NUMERIC(20,6);
DECLARE source_state TEXT;
DECLARE source_direction TEXT;
DECLARE source_org UUID;
DECLARE source_session UUID;
DECLARE source_reservation UUID;
BEGIN
  SELECT * INTO inv FROM invoices WHERE id=NEW.invoice_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'invoice not found'; END IF;
  IF inv.user_id<>NEW.user_id OR inv.currency<>NEW.currency THEN
    RAISE EXCEPTION 'invoice owner or currency mismatch';
  END IF;
  IF inv.status NOT IN ('ISSUED','PARTIALLY_PAID','PAID') THEN
    RAISE EXCEPTION 'invoice is not payable';
  END IF;
  IF NEW.payment_id IS NOT NULL THEN
    SELECT p.amount_captured,p.status,pi.organization_id,pi.charging_session_id,pi.reservation_id
    INTO source_amount,source_state,source_org,source_session,source_reservation
    FROM payments p JOIN payment_intents pi ON pi.id=p.payment_intent_id
    WHERE p.id=NEW.payment_id FOR UPDATE OF p;
    IF source_state NOT IN ('CAPTURED','PARTIALLY_REFUNDED') THEN
      RAISE EXCEPTION 'provider payment is not captured';
    END IF;
    IF source_org IS DISTINCT FROM inv.organization_id OR source_session IS DISTINCT FROM inv.charging_session_id
       OR source_reservation IS DISTINCT FROM inv.reservation_id THEN
      RAISE EXCEPTION 'provider payment purpose mismatch';
    END IF;
    SELECT source_amount-COALESCE(SUM(amount),0) INTO source_amount FROM refunds
    WHERE payment_id=NEW.payment_id AND status IN ('PROCESSING','SUCCEEDED');
  ELSE
    SELECT amount,status,direction,charging_session_id,reservation_id
    INTO source_amount,source_state,source_direction,source_session,source_reservation
    FROM wallet_transactions WHERE id=NEW.wallet_transaction_id FOR UPDATE;
    IF source_state<>'POSTED' OR source_direction<>'DEBIT' THEN
      RAISE EXCEPTION 'wallet movement is not a posted debit';
    END IF;
    IF source_session IS DISTINCT FROM inv.charging_session_id OR source_reservation IS DISTINCT FROM inv.reservation_id THEN
      RAISE EXCEPTION 'wallet debit purpose mismatch';
    END IF;
  END IF;
  IF NEW.amount_applied>source_amount THEN RAISE EXCEPTION 'source amount exceeded'; END IF;
  SELECT COALESCE(SUM(amount_applied),0) INTO used_amount FROM invoice_settlements WHERE invoice_id=NEW.invoice_id;
  IF used_amount+NEW.amount_applied>inv.grand_total THEN RAISE EXCEPTION 'invoice amount exceeded'; END IF;
  RETURN NEW;
END $$;

-- Serialize refund reservations against allocations and reject duplicate/inflated refunds.
CREATE OR REPLACE FUNCTION ev_refund_cap_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE captured NUMERIC(20,6);
DECLARE reserved NUMERIC(20,6);
DECLARE allocated NUMERIC(20,6);
DECLARE topped_up NUMERIC(20,6);
DECLARE pay_currency CHAR(3);
DECLARE pay_provider VARCHAR(40);
DECLARE pay_state VARCHAR(25);
BEGIN
  IF TG_OP='UPDATE' AND OLD.status IN ('PROCESSING','SUCCEEDED') AND
     (NEW.payment_id IS DISTINCT FROM OLD.payment_id OR NEW.amount IS DISTINCT FROM OLD.amount
      OR NEW.currency IS DISTINCT FROM OLD.currency OR NEW.provider IS DISTINCT FROM OLD.provider) THEN
    RAISE EXCEPTION 'processing refund source and amount are immutable';
  END IF;
  IF TG_OP='UPDATE' AND OLD.status='SUCCEEDED' AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'successful refund is immutable';
  END IF;
  IF NEW.status NOT IN ('PROCESSING','SUCCEEDED') THEN RETURN NEW; END IF;
  SELECT amount_captured,currency,provider,status INTO captured,pay_currency,pay_provider,pay_state
  FROM payments WHERE id=NEW.payment_id FOR UPDATE;
  IF pay_currency<>NEW.currency OR pay_provider<>NEW.provider THEN
    RAISE EXCEPTION 'refund payment currency or provider mismatch';
  END IF;
  IF pay_state NOT IN ('CAPTURED','PARTIALLY_REFUNDED') THEN
    RAISE EXCEPTION 'refund requires captured payment';
  END IF;
  SELECT COALESCE(SUM(amount),0) INTO reserved FROM refunds
  WHERE payment_id=NEW.payment_id AND status IN ('PROCESSING','SUCCEEDED') AND id<>NEW.id;
  SELECT COALESCE(SUM(amount_applied),0) INTO allocated FROM invoice_settlements
  WHERE payment_id=NEW.payment_id;
  SELECT COALESCE(SUM(amount),0) INTO topped_up FROM wallet_transactions
  WHERE topup_payment_id=NEW.payment_id AND status='POSTED';
  IF reserved+NEW.amount+allocated+topped_up>captured THEN
    RAISE EXCEPTION 'refund exceeds unallocated captured payment';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER refund_cap_check ON refunds;
CREATE TRIGGER refund_cap_check BEFORE INSERT OR UPDATE ON refunds
FOR EACH ROW EXECUTE FUNCTION ev_refund_cap_check();

-- Captures cannot be reduced or invalidated after they have funded an invoice or wallet.
CREATE FUNCTION ev_payment_funding_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE allocated NUMERIC(20,6);
DECLARE refunded NUMERIC(20,6);
DECLARE topped_up NUMERIC(20,6);
BEGIN
  IF NEW.amount_captured=OLD.amount_captured AND NEW.status=OLD.status THEN RETURN NEW; END IF;
  SELECT COALESCE(SUM(amount_applied),0) INTO allocated FROM invoice_settlements WHERE payment_id=NEW.id;
  SELECT COALESCE(SUM(amount),0) INTO refunded FROM refunds
  WHERE payment_id=NEW.id AND status IN ('PROCESSING','SUCCEEDED');
  SELECT COALESCE(SUM(amount),0) INTO topped_up FROM wallet_transactions
  WHERE topup_payment_id=NEW.id AND status='POSTED';
  IF allocated+refunded+topped_up>NEW.amount_captured THEN
    RAISE EXCEPTION 'captured payment is already allocated or refunded';
  END IF;
  IF (allocated>0 OR topped_up>0) AND NEW.status NOT IN ('CAPTURED','PARTIALLY_REFUNDED') THEN
    RAISE EXCEPTION 'funded payment must remain captured';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payment_funding_check BEFORE UPDATE OF amount_captured,status ON payments
FOR EACH ROW EXECUTE FUNCTION ev_payment_funding_check();

-- One captured top-up payment produces at most one posted wallet credit.
CREATE UNIQUE INDEX wallet_topup_payment_posted_uq ON wallet_transactions(topup_payment_id)
WHERE topup_payment_id IS NOT NULL AND status='POSTED';

CREATE OR REPLACE FUNCTION ev_wallet_post() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE delta NUMERIC(20,6);
DECLARE captured NUMERIC(20,6);
DECLARE payment_state TEXT;
DECLARE intent_purpose TEXT;
DECLARE intent_wallet UUID;
BEGIN
  IF TG_OP='UPDATE' AND OLD.status='POSTED' THEN
    RAISE EXCEPTION 'posted wallet transactions are immutable';
  END IF;
  IF NEW.status='POSTED' AND (TG_OP='INSERT' OR OLD.status <> 'POSTED') THEN
    IF NEW.topup_payment_id IS NOT NULL THEN
      IF NEW.direction<>'CREDIT' THEN RAISE EXCEPTION 'wallet top-up must be a credit'; END IF;
      SELECT p.amount_captured,p.status,pi.purpose,pi.wallet_id
      INTO captured,payment_state,intent_purpose,intent_wallet
      FROM payments p JOIN payment_intents pi ON pi.id=p.payment_intent_id
      WHERE p.id=NEW.topup_payment_id FOR UPDATE OF p;
      IF payment_state<>'CAPTURED' OR intent_purpose<>'WALLET_TOPUP'
         OR intent_wallet IS DISTINCT FROM NEW.wallet_id OR NEW.amount>captured THEN
        RAISE EXCEPTION 'wallet top-up requires matching captured payment';
      END IF;
    END IF;
    delta := CASE WHEN NEW.direction='CREDIT' THEN NEW.amount ELSE -NEW.amount END;
    UPDATE wallets SET balance_cached=balance_cached+delta, version=version+1, updated_at=now()
    WHERE id=NEW.wallet_id AND balance_cached+delta>=0;
    IF NOT FOUND THEN RAISE EXCEPTION 'wallet unavailable or insufficient balance'; END IF;
    NEW.posted_at := COALESCE(NEW.posted_at,now());
  END IF;
  RETURN NEW;
END $$;

-- A direct balance edit or missing posting must fail at commit.
CREATE FUNCTION ev_wallet_balance_reconcile() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE ledger_balance NUMERIC(20,6);
DECLARE stored_balance NUMERIC(20,6);
BEGIN
  SELECT balance_cached INTO stored_balance FROM wallets WHERE id=NEW.id;
  SELECT COALESCE(SUM(CASE WHEN direction='CREDIT' THEN amount ELSE -amount END),0)
  INTO ledger_balance FROM wallet_transactions WHERE wallet_id=NEW.id AND status='POSTED';
  IF stored_balance IS DISTINCT FROM ledger_balance THEN
    RAISE EXCEPTION 'wallet balance does not match posted movements';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER wallet_balance_reconcile AFTER INSERT OR UPDATE OF balance_cached ON wallets
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ev_wallet_balance_reconcile();
