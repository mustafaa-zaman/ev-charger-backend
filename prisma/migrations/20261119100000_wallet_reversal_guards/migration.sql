-- A posted wallet movement can have one full reversal. Settled debits need a
-- linked invoice credit workflow before their funds can be returned.
CREATE UNIQUE INDEX wallet_posted_reversal_uq ON wallet_transactions(reverses_transaction_id)
WHERE reverses_transaction_id IS NOT NULL AND status='POSTED';

CREATE OR REPLACE FUNCTION ev_wallet_post() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE delta NUMERIC(20,6);
DECLARE captured NUMERIC(20,6);
DECLARE payment_state TEXT;
DECLARE intent_purpose TEXT;
DECLARE intent_wallet UUID;
DECLARE original wallet_transactions%ROWTYPE;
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
    IF NEW.refund_payment_id IS NOT NULL THEN
      RAISE EXCEPTION 'wallet refund funding workflow is not defined';
    END IF;
    IF NEW.reverses_transaction_id IS NOT NULL THEN
      SELECT * INTO original FROM wallet_transactions WHERE id=NEW.reverses_transaction_id FOR UPDATE;
      IF original.status<>'POSTED' OR original.wallet_id<>NEW.wallet_id
         OR original.direction=NEW.direction OR original.amount<>NEW.amount THEN
        RAISE EXCEPTION 'wallet reversal must fully offset one posted movement';
      END IF;
      IF EXISTS (SELECT 1 FROM invoice_settlements WHERE wallet_transaction_id=original.id) THEN
        RAISE EXCEPTION 'settled wallet debit requires invoice credit workflow';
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
