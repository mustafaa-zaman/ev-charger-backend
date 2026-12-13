-- Durable trusted order identity, separate from individual payment attempts.
CREATE TABLE provider_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_intent_id uuid NOT NULL,
  user_id uuid NOT NULL,
  provider varchar(40) NOT NULL,
  attempt_number integer NOT NULL,
  provider_order_id varchar(255),
  receipt varchar(40) NOT NULL,
  amount_minor bigint NOT NULL,
  currency char(3) NOT NULL,
  status varchar(20) NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT provider_orders_intent_fk FOREIGN KEY (payment_intent_id,user_id,currency)
    REFERENCES payment_intents(id,user_id,currency) ON DELETE RESTRICT,
  CONSTRAINT provider_orders_values_ck CHECK (
    attempt_number > 0 AND amount_minor > 0 AND
    status IN ('CREATING','CREATED','FAILED','EXPIRED','PAID')),
  CONSTRAINT provider_orders_created_id_ck CHECK (
    (status IN ('CREATED','PAID') AND provider_order_id IS NOT NULL) OR
    (status NOT IN ('CREATED','PAID')))
);
CREATE UNIQUE INDEX provider_orders_attempt_uq
  ON provider_orders(payment_intent_id,provider,attempt_number);
CREATE UNIQUE INDEX provider_orders_provider_id_uq
  ON provider_orders(provider,provider_order_id);
CREATE UNIQUE INDEX provider_orders_receipt_uq ON provider_orders(provider,receipt);
CREATE INDEX provider_orders_reconcile_idx ON provider_orders(status,updated_at);
CREATE INDEX provider_orders_user_created_idx ON provider_orders(user_id,created_at DESC);

-- Existing optional provider IDs must identify at most one record.
CREATE UNIQUE INDEX payments_provider_payment_id_uq
  ON payments(provider,provider_payment_id) WHERE provider_payment_id IS NOT NULL;
CREATE UNIQUE INDEX refunds_provider_refund_id_uq
  ON refunds(provider,provider_refund_id) WHERE provider_refund_id IS NOT NULL;

ALTER TABLE provider_orders ENABLE ROW LEVEL SECURITY;
CREATE POLICY provider_orders_customer_select ON provider_orders FOR SELECT
  USING (user_id = NULLIF(current_setting('app.user_id',true),'')::uuid OR
    current_setting('app.is_platform_admin',true)='true' OR
    EXISTS (SELECT 1 FROM payment_intents pi WHERE pi.id=payment_intent_id
      AND pi.organization_id=NULLIF(current_setting('app.organization_id',true),'')::uuid));
CREATE POLICY provider_orders_internal_insert ON provider_orders FOR INSERT
  WITH CHECK (current_setting('app.is_platform_admin',true)='true');
CREATE POLICY provider_orders_internal_update ON provider_orders FOR UPDATE
  USING (current_setting('app.is_platform_admin',true)='true')
  WITH CHECK (current_setting('app.is_platform_admin',true)='true');

GRANT SELECT,INSERT,UPDATE ON provider_orders TO ev_charger_app;
