-- A hold reserves existing wallet value without posting a debit or fabricating funding.
CREATE TABLE wallet_holds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wallet_id uuid NOT NULL,
  user_id uuid NOT NULL,
  currency char(3) NOT NULL,
  charging_session_id uuid,
  reservation_id uuid,
  amount numeric(20,6) NOT NULL,
  status varchar(20) NOT NULL,
  idempotency_key varchar(150) NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  expires_at timestamptz(6),
  released_at timestamptz(6),
  CONSTRAINT wallet_holds_wallet_fk FOREIGN KEY (wallet_id,user_id,currency)
    REFERENCES wallets(id,user_id,currency) ON DELETE RESTRICT,
  CONSTRAINT wallet_holds_session_fk FOREIGN KEY (charging_session_id,user_id)
    REFERENCES charging_sessions(id,user_id) ON DELETE RESTRICT,
  CONSTRAINT wallet_holds_reservation_fk FOREIGN KEY (reservation_id,user_id)
    REFERENCES reservations(id,user_id) ON DELETE RESTRICT,
  CONSTRAINT wallet_holds_values_ck CHECK (
    amount > 0 AND num_nonnulls(charging_session_id,reservation_id)=1 AND
    status IN ('ACTIVE','CONSUMED','RELEASED') AND
    (status='RELEASED')=(released_at IS NOT NULL) AND
    (expires_at IS NULL OR expires_at > created_at))
);
CREATE UNIQUE INDEX wallet_holds_owner_uq ON wallet_holds(id,wallet_id,user_id,currency);
CREATE UNIQUE INDEX wallet_holds_idempotency_uq ON wallet_holds(wallet_id,idempotency_key);
CREATE INDEX wallet_holds_available_idx ON wallet_holds(wallet_id,status);
CREATE INDEX wallet_holds_session_idx ON wallet_holds(charging_session_id);
CREATE INDEX wallet_holds_reservation_idx ON wallet_holds(reservation_id);

ALTER TABLE wallet_transactions ADD COLUMN wallet_hold_id uuid;
ALTER TABLE wallet_transactions ADD CONSTRAINT wallet_transactions_hold_fk
  FOREIGN KEY (wallet_hold_id,wallet_id,user_id,currency)
  REFERENCES wallet_holds(id,wallet_id,user_id,currency) ON DELETE RESTRICT;
CREATE UNIQUE INDEX wallet_hold_posted_debit_uq ON wallet_transactions(wallet_hold_id)
  WHERE wallet_hold_id IS NOT NULL AND status='POSTED';

CREATE FUNCTION ev_wallet_hold_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE balance numeric(20,6);
DECLARE already_held numeric(20,6);
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'wallet holds cannot be deleted'; END IF;
  IF TG_OP='UPDATE' THEN
    IF NEW.wallet_id IS DISTINCT FROM OLD.wallet_id OR NEW.user_id IS DISTINCT FROM OLD.user_id
      OR NEW.currency IS DISTINCT FROM OLD.currency
      OR NEW.charging_session_id IS DISTINCT FROM OLD.charging_session_id
      OR NEW.reservation_id IS DISTINCT FROM OLD.reservation_id
      OR NEW.amount IS DISTINCT FROM OLD.amount OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
      OR OLD.status <> 'ACTIVE' OR NEW.status NOT IN ('CONSUMED','RELEASED') THEN
      RAISE EXCEPTION 'wallet hold source and terminal state are immutable';
    END IF;
  ELSIF NEW.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'new wallet hold must be active';
  END IF;
  SELECT balance_cached INTO balance FROM wallets WHERE id=NEW.wallet_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'wallet unavailable'; END IF;
  IF TG_OP='INSERT' THEN
    SELECT COALESCE(SUM(amount),0) INTO already_held FROM wallet_holds
      WHERE wallet_id=NEW.wallet_id AND status='ACTIVE';
    IF already_held+NEW.amount>balance THEN RAISE EXCEPTION 'insufficient unheld wallet balance'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER wallet_hold_guard BEFORE INSERT OR UPDATE OR DELETE ON wallet_holds
  FOR EACH ROW EXECUTE FUNCTION ev_wallet_hold_guard();

-- This trigger sorts before wallet_post; both it and hold changes lock wallets
-- before checking active holds. It prevents unrelated debits spending a hold.
CREATE FUNCTION ev_wallet_hold_debit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE balance numeric(20,6);
DECLARE held numeric(20,6);
DECLARE hold wallet_holds%ROWTYPE;
BEGIN
  IF NEW.wallet_hold_id IS NOT NULL AND NEW.direction <> 'DEBIT' THEN
    RAISE EXCEPTION 'wallet hold may only back a debit';
  END IF;
  IF NEW.status <> 'POSTED' OR NEW.direction <> 'DEBIT' OR
     (TG_OP='UPDATE' AND OLD.status='POSTED') THEN RETURN NEW; END IF;
  SELECT balance_cached INTO balance FROM wallets WHERE id=NEW.wallet_id FOR UPDATE;
  SELECT COALESCE(SUM(amount),0) INTO held FROM wallet_holds
    WHERE wallet_id=NEW.wallet_id AND status='ACTIVE';
  IF balance-NEW.amount<held THEN RAISE EXCEPTION 'wallet debit would consume reserved funds'; END IF;
  IF NEW.wallet_hold_id IS NOT NULL THEN
    SELECT * INTO hold FROM wallet_holds WHERE id=NEW.wallet_hold_id;
    IF NOT FOUND OR hold.wallet_id<>NEW.wallet_id OR hold.status<>'CONSUMED'
      OR hold.amount<NEW.amount
      OR (hold.charging_session_id IS NOT NULL AND NEW.transaction_type<>'CHARGING')
      OR (hold.reservation_id IS NOT NULL AND NEW.transaction_type<>'RESERVATION')
      OR hold.charging_session_id IS DISTINCT FROM NEW.charging_session_id
      OR hold.reservation_id IS DISTINCT FROM NEW.reservation_id THEN
      RAISE EXCEPTION 'wallet debit does not match a consumed hold';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER wallet_hold_debit_guard BEFORE INSERT OR UPDATE ON wallet_transactions
  FOR EACH ROW EXECUTE FUNCTION ev_wallet_hold_debit_guard();

-- Consuming a hold must end in a posted matching debit in the same transaction.
CREATE FUNCTION ev_wallet_hold_consumed_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status='CONSUMED' AND NOT EXISTS (
    SELECT 1 FROM wallet_transactions wt WHERE wt.wallet_hold_id=NEW.id
      AND wt.status='POSTED' AND wt.direction='DEBIT'
      AND wt.wallet_id=NEW.wallet_id AND wt.user_id=NEW.user_id
      AND wt.currency=NEW.currency AND wt.amount>0 AND wt.amount<=NEW.amount
      AND wt.charging_session_id IS NOT DISTINCT FROM NEW.charging_session_id
      AND wt.reservation_id IS NOT DISTINCT FROM NEW.reservation_id
      AND ((NEW.charging_session_id IS NOT NULL AND wt.transaction_type='CHARGING') OR
        (NEW.reservation_id IS NOT NULL AND wt.transaction_type='RESERVATION'))) THEN
    RAISE EXCEPTION 'consumed hold requires posted wallet debit';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER wallet_hold_consumed_check AFTER INSERT OR UPDATE ON wallet_holds
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ev_wallet_hold_consumed_check();

ALTER TABLE wallet_holds ENABLE ROW LEVEL SECURITY;
CREATE POLICY wallet_holds_customer_select ON wallet_holds FOR SELECT
  USING (user_id=NULLIF(current_setting('app.user_id',true),'')::uuid OR
    current_setting('app.is_platform_admin',true)='true');
CREATE POLICY wallet_holds_internal_insert ON wallet_holds FOR INSERT
  WITH CHECK (current_setting('app.is_platform_admin',true)='true');
CREATE POLICY wallet_holds_internal_update ON wallet_holds FOR UPDATE
  USING (current_setting('app.is_platform_admin',true)='true')
  WITH CHECK (current_setting('app.is_platform_admin',true)='true');
GRANT SELECT,INSERT,UPDATE ON wallet_holds TO ev_charger_app;
