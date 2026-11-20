-- Attempts under one intent may be retried, but their total captured money
-- cannot exceed the amount the customer authorized for that intent.
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM payment_intents pi JOIN payments p ON p.payment_intent_id = pi.id
    GROUP BY pi.id, pi.amount HAVING SUM(p.amount_captured) > pi.amount
  ) THEN
    RAISE EXCEPTION 'existing payment intent captures exceed authorized amounts';
  END IF;
END $$;

CREATE FUNCTION ev_payment_intent_capture_cap() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE intent_amount NUMERIC(20,6);
DECLARE already_captured NUMERIC(20,6);
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.payment_intent_id IS DISTINCT FROM OLD.payment_intent_id
      OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.currency IS DISTINCT FROM OLD.currency) THEN
    RAISE EXCEPTION 'payment attempt identity is immutable';
  END IF;
  SELECT amount INTO intent_amount FROM payment_intents
  WHERE id = NEW.payment_intent_id FOR UPDATE;
  SELECT COALESCE(SUM(amount_captured), 0) INTO already_captured FROM payments
  WHERE payment_intent_id = NEW.payment_intent_id AND id <> NEW.id;
  IF already_captured + NEW.amount_captured > intent_amount THEN
    RAISE EXCEPTION 'captured attempts exceed payment intent amount';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payment_intent_capture_cap BEFORE INSERT OR UPDATE OF
  payment_intent_id, user_id, currency, amount_captured ON payments
FOR EACH ROW EXECUTE FUNCTION ev_payment_intent_capture_cap();

CREATE FUNCTION ev_payment_intent_amount_floor() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE captured NUMERIC(20,6);
BEGIN
  SELECT COALESCE(SUM(amount_captured), 0) INTO captured FROM payments
  WHERE payment_intent_id = NEW.id;
  IF NEW.amount < captured THEN
    RAISE EXCEPTION 'payment intent amount is below captured attempts';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payment_intent_amount_floor BEFORE UPDATE OF amount ON payment_intents
FOR EACH ROW EXECUTE FUNCTION ev_payment_intent_amount_floor();
