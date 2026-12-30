-- Organization commission, earnings subledger and monthly statements.

-- 1. Commission configuration. NULL = not configured, 0 = configured as zero.
ALTER TABLE organization_settings
  ADD COLUMN commission_rate_percent NUMERIC(7,4),
  ADD CONSTRAINT organization_settings_commission_rate_ck
    CHECK (commission_rate_percent BETWEEN 0 AND 100);

-- organization_settings is writable in an organization context, so RLS alone
-- cannot protect this column.
CREATE FUNCTION ev_commission_rate_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('app.is_platform_admin', true) IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'commission rate requires platform administration';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER commission_rate_insert_guard BEFORE INSERT ON organization_settings
FOR EACH ROW WHEN (NEW.commission_rate_percent IS NOT NULL)
EXECUTE FUNCTION ev_commission_rate_guard();
CREATE TRIGGER commission_rate_update_guard BEFORE UPDATE ON organization_settings
FOR EACH ROW WHEN (NEW.commission_rate_percent IS DISTINCT FROM OLD.commission_rate_percent)
EXECUTE FUNCTION ev_commission_rate_guard();

-- 2. Commission terms live in invoices.billing_snapshot->'commission' and are
-- frozen once the invoice has left DRAFT.
CREATE FUNCTION ev_invoice_commission_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'issued invoice commission terms are immutable'; END $$;
CREATE TRIGGER invoice_commission_frozen BEFORE UPDATE OF billing_snapshot ON invoices
FOR EACH ROW WHEN (OLD.status <> 'DRAFT' AND
  OLD.billing_snapshot->'commission' IS DISTINCT FROM NEW.billing_snapshot->'commission')
EXECUTE FUNCTION ev_invoice_commission_frozen();

-- 3. Finalized monthly statements.
CREATE TABLE organization_statements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  currency CHAR(3) NOT NULL,
  statement_month DATE NOT NULL,
  timezone VARCHAR(60) NOT NULL,
  period_start TIMESTAMPTZ(6) NOT NULL,
  period_end TIMESTAMPTZ(6) NOT NULL,
  opening_balance NUMERIC(20,6) NOT NULL,
  gross_collected NUMERIC(20,6) NOT NULL,
  gross_refunded NUMERIC(20,6) NOT NULL,
  tax_collected NUMERIC(20,6) NOT NULL,
  tax_refunded NUMERIC(20,6) NOT NULL,
  commission_earned NUMERIC(20,6) NOT NULL,
  commission_reversed NUMERIC(20,6) NOT NULL,
  payouts_total NUMERIC(20,6) NOT NULL,
  payouts_reversed NUMERIC(20,6) NOT NULL,
  closing_balance NUMERIC(20,6) NOT NULL,
  finalized_at TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  finalized_by_user_id UUID REFERENCES users(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT uq_organization_statements_month UNIQUE (organization_id, currency, statement_month),
  CONSTRAINT uq_organization_statements_tenant UNIQUE (id, organization_id, currency),
  CONSTRAINT organization_statements_month_ck CHECK (EXTRACT(DAY FROM statement_month) = 1),
  CONSTRAINT organization_statements_period_ck CHECK (period_end > period_start),
  -- PostgreSQL reads a numeric offset such as +05:30 with the opposite sign.
  CONSTRAINT organization_statements_timezone_ck CHECK (timezone ~ '^[A-Za-z]'),
  CONSTRAINT organization_statements_amounts_ck CHECK (
    gross_collected >= 0 AND gross_refunded >= 0 AND tax_collected >= 0 AND tax_refunded >= 0
    AND commission_earned >= 0 AND commission_reversed >= 0 AND payouts_total >= 0
    AND payouts_reversed >= 0),
  CONSTRAINT organization_statements_balance_ck CHECK (closing_balance = opening_balance
    + (gross_collected - gross_refunded) - (commission_earned - commission_reversed)
    - (payouts_total - payouts_reversed))
);

-- 4. Append-only organization subledger. Amounts are signed:
-- SETTLEMENT positive, REFUND negative, PAYOUT negative payable only,
-- PAYOUT_REVERSAL cancels one payout and carries its own evidence:
--   RETURNED or FAILED: the bank's return or rejection reference and its time.
--   RECORDED_IN_ERROR: the reference proving the record was wrong; no bank event.
-- Organization balance = SUM(payable_amount).
-- bank_event_at is when the bank completed a payout, or returned or rejected it.
CREATE TABLE organization_financial_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  currency CHAR(3) NOT NULL,
  entry_type VARCHAR(20) NOT NULL,
  station_id UUID,
  invoice_id UUID,
  invoice_settlement_id UUID REFERENCES invoice_settlements(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  wallet_transaction_id UUID REFERENCES wallet_transactions(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  statement_id UUID,
  reverses_entry_id UUID,
  reversal_type VARCHAR(20),
  commission_rate_percent NUMERIC(7,4),
  gross_amount NUMERIC(20,6) NOT NULL DEFAULT 0,
  tax_amount NUMERIC(20,6) NOT NULL,
  commission_amount NUMERIC(20,6) NOT NULL,
  payable_amount NUMERIC(20,6) NOT NULL,
  bank_reference VARCHAR(100),
  bank_event_at TIMESTAMPTZ(6),
  recorded_by_user_id UUID REFERENCES users(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  idempotency_key VARCHAR(150),
  reason VARCHAR(500),
  posted_at TIMESTAMPTZ(6) NOT NULL,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT uq_org_financial_entries_tenant UNIQUE (id, organization_id, currency),
  CONSTRAINT fk_org_financial_entries_reversal FOREIGN KEY (reverses_entry_id, organization_id, currency)
    REFERENCES organization_financial_entries(id, organization_id, currency) ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT fk_org_financial_entries_station FOREIGN KEY (station_id, organization_id)
    REFERENCES stations(id, organization_id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT fk_org_financial_entries_invoice FOREIGN KEY (invoice_id, currency)
    REFERENCES invoices(id, currency) ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT fk_org_financial_entries_statement FOREIGN KEY (statement_id, organization_id, currency)
    REFERENCES organization_statements(id, organization_id, currency) ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT org_financial_entries_shape_ck CHECK (
    (entry_type = 'SETTLEMENT'
      AND num_nulls(station_id, invoice_id, invoice_settlement_id, commission_rate_percent) = 0
      AND num_nonnulls(wallet_transaction_id, statement_id, bank_reference, bank_event_at,
        recorded_by_user_id, idempotency_key, reverses_entry_id, reversal_type, reason) = 0
      AND gross_amount > 0)
    OR (entry_type = 'REFUND'
      AND num_nulls(station_id, invoice_id, wallet_transaction_id, commission_rate_percent) = 0
      AND num_nonnulls(invoice_settlement_id, statement_id, bank_reference, bank_event_at,
        recorded_by_user_id, idempotency_key, reverses_entry_id, reversal_type, reason) = 0
      AND gross_amount < 0)
    OR (entry_type = 'PAYOUT'
      AND num_nulls(statement_id, bank_reference, bank_event_at, recorded_by_user_id,
        idempotency_key) = 0
      AND num_nonnulls(station_id, invoice_id, invoice_settlement_id, wallet_transaction_id,
        commission_rate_percent, reverses_entry_id, reversal_type) = 0
      AND gross_amount = 0 AND payable_amount < 0)
    OR (entry_type = 'PAYOUT_REVERSAL'
      AND num_nulls(statement_id, reverses_entry_id, reversal_type, bank_reference, reason,
        recorded_by_user_id, idempotency_key) = 0
      AND num_nonnulls(station_id, invoice_id, invoice_settlement_id, wallet_transaction_id,
        commission_rate_percent) = 0
      AND ((reversal_type IN ('RETURNED', 'FAILED') AND bank_event_at IS NOT NULL)
        OR (reversal_type = 'RECORDED_IN_ERROR' AND bank_event_at IS NULL))
      AND gross_amount = 0 AND payable_amount > 0)),
  -- Exact tax and commission values are enforced by the entry trigger.
  CONSTRAINT org_financial_entries_amounts_ck CHECK (
    (entry_type IN ('SETTLEMENT', 'REFUND') AND payable_amount = gross_amount - commission_amount
      AND tax_amount BETWEEN LEAST(gross_amount, 0) AND GREATEST(gross_amount, 0)
      AND commission_amount BETWEEN LEAST(gross_amount - tax_amount, 0)
        AND GREATEST(gross_amount - tax_amount, 0))
    OR (entry_type IN ('PAYOUT', 'PAYOUT_REVERSAL') AND tax_amount = 0 AND commission_amount = 0)),
  CONSTRAINT org_financial_entries_reference_ck CHECK (
    length(regexp_replace(upper(bank_reference), '[^A-Z0-9]', '', 'g')) >= 6),
  CONSTRAINT org_financial_entries_reason_ck CHECK (btrim(reason) <> ''),
  CONSTRAINT org_financial_entries_rate_ck CHECK (commission_rate_percent BETWEEN 0 AND 100)
);

-- One financial effect per source and one reversal per payout.
CREATE UNIQUE INDEX org_financial_entries_settlement_uq
  ON organization_financial_entries(invoice_settlement_id) WHERE invoice_settlement_id IS NOT NULL;
CREATE UNIQUE INDEX org_financial_entries_refund_uq
  ON organization_financial_entries(wallet_transaction_id) WHERE wallet_transaction_id IS NOT NULL;
CREATE UNIQUE INDEX org_financial_entries_reversal_uq
  ON organization_financial_entries(reverses_entry_id) WHERE reverses_entry_id IS NOT NULL;
-- Active payout lookup of one statement.
CREATE INDEX org_financial_entries_statement_ix
  ON organization_financial_entries(statement_id) WHERE statement_id IS NOT NULL;
-- Bank reference lookup across all organizations. Not unique: a payout recorded
-- for the wrong organization is reversed and recorded again with its reference.
CREATE INDEX org_financial_entries_bank_reference_ix
  ON organization_financial_entries((regexp_replace(upper(bank_reference), '[^A-Z0-9]', '', 'g')))
  WHERE bank_reference IS NOT NULL;
CREATE UNIQUE INDEX org_financial_entries_payout_key_uq
  ON organization_financial_entries(organization_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
-- Prior recognized totals of one invoice, read while its row is locked.
CREATE INDEX org_financial_entries_invoice_ix
  ON organization_financial_entries(invoice_id) WHERE invoice_id IS NOT NULL;
-- Statement totals, current balance, transaction list and station report.
CREATE INDEX org_financial_entries_period_ix
  ON organization_financial_entries(organization_id, currency, posted_at DESC, id);

-- Postings share the organization finance lock; statements and payouts take it
-- exclusively. A posting therefore commits before a period closes or receives a
-- later posting time, and customer payments never block each other here.
-- This function is the only place that calculates tax and commission. The caller
-- supplies the source and gross amount; omitted values are filled in, and any
-- supplied value that differs is refused.
CREATE FUNCTION ev_org_financial_entry_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE lock_key BIGINT := hashtextextended('orgfin:' || NEW.organization_id::text, 0);
DECLARE reference_key TEXT := regexp_replace(upper(NEW.bank_reference), '[^A-Z0-9]', '', 'g');
DECLARE inv RECORD;
DECLARE source RECORD;
DECLARE payout RECORD;
DECLARE eligible RECORD;
DECLARE prior RECORD;
DECLARE collected NUMERIC;
DECLARE tax NUMERIC;
DECLARE commission NUMERIC;
BEGIN
  IF NEW.entry_type IN ('PAYOUT', 'PAYOUT_REVERSAL') THEN
    IF current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION 'payouts require read committed isolation';
    END IF;
    PERFORM pg_advisory_xact_lock(lock_key);
    NEW.tax_amount := COALESCE(NEW.tax_amount, 0);
    NEW.commission_amount := COALESCE(NEW.commission_amount, 0);
    IF NEW.bank_event_at > clock_timestamp() THEN
      RAISE EXCEPTION 'bank event time is in the future';
    END IF;
    IF NEW.entry_type = 'PAYOUT_REVERSAL' THEN
      SELECT p.bank_event_at, regexp_replace(upper(p.bank_reference), '[^A-Z0-9]', '', 'g') AS reference_key
        INTO payout FROM organization_financial_entries p
        WHERE p.id = NEW.reverses_entry_id AND p.organization_id = NEW.organization_id
          AND p.entry_type = 'PAYOUT' AND p.statement_id = NEW.statement_id
          AND p.payable_amount = -NEW.payable_amount;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'reversal does not match its payout';
      END IF;
      IF payout.reference_key = reference_key THEN
        RAISE EXCEPTION 'reversal evidence must differ from the payout reference';
      END IF;
      IF NEW.bank_event_at < payout.bank_event_at THEN
        RAISE EXCEPTION 'bank return precedes the payout';
      END IF;
    ELSE
      -- One active payout per statement; a reversed one may be paid again.
      IF EXISTS (SELECT 1 FROM organization_financial_entries p
          WHERE p.statement_id = NEW.statement_id AND p.entry_type = 'PAYOUT'
            AND NOT EXISTS (SELECT 1 FROM organization_financial_entries v
              WHERE v.reverses_entry_id = p.id)) THEN
        RAISE EXCEPTION 'statement already has a payout';
      END IF;
      -- Later payouts, and later refunds of earnings from the closed periods,
      -- reduce the statement balance. New earnings wait for their own statement.
      -- "at_transfer" leaves out only customer refunds posted after the transfer.
      -- Payouts and reversals of every statement count in full in both values, so
      -- an earlier bank time never frees a balance another payout has consumed.
      SELECT s.period_end,
          s.closing_balance + COALESCE(SUM(CASE WHEN e.invoice_id IS NULL THEN e.net
            ELSE LEAST(e.net, 0) END), 0) AS now,
          s.closing_balance + COALESCE(SUM(CASE WHEN e.invoice_id IS NULL THEN e.net
            ELSE LEAST(e.net_at_transfer, 0) END), 0) AS at_transfer
        INTO eligible FROM organization_statements s
        LEFT JOIN LATERAL (SELECT p.invoice_id, SUM(p.payable_amount) AS net,
            SUM(p.payable_amount) FILTER (WHERE p.posted_at <= NEW.bank_event_at) AS net_at_transfer
          FROM organization_financial_entries p
          WHERE p.organization_id = s.organization_id AND p.currency = s.currency
            AND p.posted_at >= s.period_end
          GROUP BY p.invoice_id) e ON true
        WHERE s.id = NEW.statement_id AND s.organization_id = NEW.organization_id
          AND s.currency = NEW.currency
        GROUP BY s.id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'payout does not match its statement';
      END IF;
      IF NEW.bank_event_at < eligible.period_end THEN
        RAISE EXCEPTION 'bank event precedes the end of the statement period';
      END IF;
      -- A transfer the bank completed before a later refund is recorded in full
      -- with a reason; the balance then goes negative and carries forward.
      IF -NEW.payable_amount > eligible.now AND (NEW.reason IS NULL
          OR -NEW.payable_amount > eligible.at_transfer) THEN
        RAISE EXCEPTION 'payout exceeds the eligible balance';
      END IF;
    END IF;
    -- One bank transfer or return is recorded once across all organizations.
    IF NEW.reversal_type IS DISTINCT FROM 'RECORDED_IN_ERROR' THEN
      PERFORM pg_advisory_xact_lock(hashtextextended('bankref:' || reference_key, 0));
      IF EXISTS (SELECT 1 FROM organization_financial_entries p
          WHERE regexp_replace(upper(p.bank_reference), '[^A-Z0-9]', '', 'g') = reference_key
            AND p.reversal_type IS DISTINCT FROM 'RECORDED_IN_ERROR'
            AND NOT EXISTS (SELECT 1 FROM organization_financial_entries v
              WHERE v.reverses_entry_id = p.id AND v.reversal_type = 'RECORDED_IN_ERROR')) THEN
        RAISE EXCEPTION 'bank reference is already recorded';
      END IF;
    END IF;
  ELSE
    -- Settlement and refund callers already hold this invoice lock. Taking it
    -- again costs no wait and keeps the prior totals below current.
    SELECT i.organization_id, i.reservation_id, i.grand_total, i.tax_total,
        (i.billing_snapshot->'commission'->>'ratePercent')::numeric AS rate,
        COALESCE(cs.station_id, r.station_id) AS station_id
      INTO inv FROM invoices i
      LEFT JOIN charging_sessions cs ON cs.id = i.charging_session_id
      LEFT JOIN reservations r ON r.id = i.reservation_id
      WHERE i.id = NEW.invoice_id FOR UPDATE OF i;
    PERFORM pg_advisory_xact_lock_shared(lock_key);
    IF inv.organization_id IS DISTINCT FROM NEW.organization_id
       OR COALESCE(NEW.station_id, inv.station_id) IS DISTINCT FROM inv.station_id
       OR COALESCE(NEW.commission_rate_percent, inv.rate) IS DISTINCT FROM inv.rate THEN
      RAISE EXCEPTION 'financial entry does not match its invoice';
    END IF;
    NEW.station_id := inv.station_id;
    NEW.commission_rate_percent := inv.rate;
    IF NEW.entry_type = 'SETTLEMENT' THEN
      SELECT s.invoice_id, s.amount_applied INTO source
        FROM invoice_settlements s WHERE s.id = NEW.invoice_settlement_id;
      IF source.invoice_id IS DISTINCT FROM NEW.invoice_id
         OR source.amount_applied IS DISTINCT FROM NEW.gross_amount THEN
        RAISE EXCEPTION 'financial entry does not match its settlement';
      END IF;
    ELSE
      SELECT w.reservation_id, w.currency, w.amount, w.status, w.direction, w.transaction_type
        INTO source FROM wallet_transactions w WHERE w.id = NEW.wallet_transaction_id;
      IF source.reservation_id IS NULL OR source.reservation_id IS DISTINCT FROM inv.reservation_id
         OR source.currency IS DISTINCT FROM NEW.currency
         OR source.amount IS DISTINCT FROM -NEW.gross_amount
         OR source.status <> 'POSTED' OR source.direction <> 'CREDIT'
         OR source.transaction_type <> 'REFUND' THEN
        RAISE EXCEPTION 'financial entry does not match its refund';
      END IF;
    END IF;
    SELECT COALESCE(SUM(e.gross_amount), 0) AS gross, COALESCE(SUM(e.tax_amount), 0) AS tax,
        COALESCE(SUM(e.commission_amount), 0) AS commission
      INTO prior FROM organization_financial_entries e WHERE e.invoice_id = NEW.invoice_id;
    collected := prior.gross + NEW.gross_amount;
    IF collected NOT BETWEEN 0 AND inv.grand_total THEN
      RAISE EXCEPTION 'collected amount is outside the invoice total';
    END IF;
    -- Cumulative values for the whole collected amount, rounded half up to six
    -- decimals in exact arithmetic. Each entry posts the change, so residuals
    -- settle on the last payment and a full refund returns to zero.
    tax := div(2 * collected * inv.tax_total * 1000000 + inv.grand_total, 2 * inv.grand_total)
      * 0.000001;
    commission := round((collected - tax) * inv.rate * 0.01, 6) - prior.commission;
    tax := tax - prior.tax;
    IF COALESCE(NEW.tax_amount, tax) <> tax OR COALESCE(NEW.commission_amount, commission) <> commission
       OR COALESCE(NEW.payable_amount, NEW.gross_amount - commission) <> NEW.gross_amount - commission THEN
      RAISE EXCEPTION 'financial entry does not match the commission calculation';
    END IF;
    NEW.tax_amount := tax;
    NEW.commission_amount := commission;
    NEW.payable_amount := NEW.gross_amount - commission;
  END IF;
  -- A server clock correction must not post into an already closed period.
  NEW.posted_at := GREATEST(clock_timestamp(), (SELECT MAX(s.period_end)
    FROM organization_statements s
    WHERE s.organization_id = NEW.organization_id AND s.currency = NEW.currency));
  RETURN NEW;
END $$;
CREATE TRIGGER org_financial_entry_check BEFORE INSERT ON organization_financial_entries
FOR EACH ROW EXECUTE FUNCTION ev_org_financial_entry_check();
CREATE TRIGGER org_financial_entry_immutable BEFORE UPDATE OR DELETE ON organization_financial_entries
FOR EACH ROW EXECUTE FUNCTION ev_reject_change();

-- The caller takes the same exclusive lock before reading the totals. Taking it
-- again here is free; totals read without it are stale and fail the comparison.
CREATE FUNCTION ev_org_statement_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE previous RECORD;
DECLARE first_posted_at TIMESTAMPTZ;
DECLARE actual RECORD;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'statements require read committed isolation';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('orgfin:' || NEW.organization_id::text, 0));
  IF EXISTS (SELECT 1 FROM organization_statements s
      WHERE s.organization_id = NEW.organization_id AND s.currency = NEW.currency
        AND s.statement_month = NEW.statement_month) THEN
    RETURN NEW; -- the unique month constraint reports the duplicate
  END IF;
  IF NEW.timezone IS DISTINCT FROM (SELECT o.default_timezone FROM organizations o
      WHERE o.id = NEW.organization_id) THEN
    RAISE EXCEPTION 'statement timezone does not match the organization';
  END IF;
  IF NEW.period_end <> (NEW.statement_month + INTERVAL '1 month') AT TIME ZONE NEW.timezone THEN
    RAISE EXCEPTION 'statement must end with its reporting month';
  END IF;
  IF NEW.period_end > clock_timestamp() THEN
    RAISE EXCEPTION 'statement period is not complete';
  END IF;
  SELECT s.period_end, s.closing_balance, s.statement_month INTO previous
    FROM organization_statements s
    WHERE s.organization_id = NEW.organization_id AND s.currency = NEW.currency
    ORDER BY s.statement_month DESC LIMIT 1;
  IF FOUND THEN
    -- The start stays at the previous end even if the timezone has changed.
    IF NEW.statement_month <> (previous.statement_month + INTERVAL '1 month')::date
       OR NEW.period_start <> previous.period_end
       OR NEW.opening_balance <> previous.closing_balance THEN
      RAISE EXCEPTION 'statement does not follow the previous statement';
    END IF;
  ELSE
    SELECT MIN(e.posted_at) INTO first_posted_at FROM organization_financial_entries e
      WHERE e.organization_id = NEW.organization_id AND e.currency = NEW.currency;
    IF NEW.period_start <> NEW.statement_month::timestamp AT TIME ZONE NEW.timezone
       OR first_posted_at IS NULL OR first_posted_at < NEW.period_start
       OR first_posted_at >= NEW.period_end OR NEW.opening_balance <> 0 THEN
      RAISE EXCEPTION 'first statement must cover the month of the first entry and open at zero';
    END IF;
  END IF;
  -- Closed periods cannot gain entries, so checking this period and the chain
  -- above also proves the balance of the whole history.
  SELECT COALESCE(SUM(e.gross_amount) FILTER (WHERE e.entry_type = 'SETTLEMENT'), 0) AS gross_collected,
      COALESCE(-SUM(e.gross_amount) FILTER (WHERE e.entry_type = 'REFUND'), 0) AS gross_refunded,
      COALESCE(SUM(e.tax_amount) FILTER (WHERE e.entry_type = 'SETTLEMENT'), 0) AS tax_collected,
      COALESCE(-SUM(e.tax_amount) FILTER (WHERE e.entry_type = 'REFUND'), 0) AS tax_refunded,
      COALESCE(SUM(e.commission_amount) FILTER (WHERE e.entry_type = 'SETTLEMENT'), 0) AS commission_earned,
      COALESCE(-SUM(e.commission_amount) FILTER (WHERE e.entry_type = 'REFUND'), 0) AS commission_reversed,
      COALESCE(-SUM(e.payable_amount) FILTER (WHERE e.entry_type = 'PAYOUT'), 0) AS payouts_total,
      COALESCE(SUM(e.payable_amount) FILTER (WHERE e.entry_type = 'PAYOUT_REVERSAL'), 0) AS payouts_reversed,
      COALESCE(SUM(e.payable_amount), 0) AS net
    INTO actual FROM organization_financial_entries e
    WHERE e.organization_id = NEW.organization_id AND e.currency = NEW.currency
      AND e.posted_at >= NEW.period_start AND e.posted_at < NEW.period_end;
  IF (NEW.gross_collected, NEW.gross_refunded, NEW.tax_collected, NEW.tax_refunded,
      NEW.commission_earned, NEW.commission_reversed, NEW.payouts_total, NEW.payouts_reversed,
      NEW.closing_balance - NEW.opening_balance) IS DISTINCT FROM
     (actual.gross_collected, actual.gross_refunded, actual.tax_collected, actual.tax_refunded,
      actual.commission_earned, actual.commission_reversed, actual.payouts_total,
      actual.payouts_reversed, actual.net) THEN
    RAISE EXCEPTION 'statement does not reconcile with posted entries';
  END IF;
  NEW.finalized_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER org_statement_check BEFORE INSERT ON organization_statements
FOR EACH ROW EXECUTE FUNCTION ev_org_statement_check();
CREATE TRIGGER org_statement_immutable BEFORE UPDATE OR DELETE ON organization_statements
FOR EACH ROW EXECUTE FUNCTION ev_reject_change();

-- 5. RLS: owners read their own rows, no organization context can write, and no
-- UPDATE or DELETE policy exists.
-- The owner check is skipped in trusted contexts: internal policies already allow
-- them, and evaluating it added over 20 ms to every customer payment.
ALTER TABLE organization_financial_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE organization_statements ENABLE ROW LEVEL SECURITY;

CREATE POLICY org_financial_entries_internal_select ON organization_financial_entries FOR SELECT
  USING (current_setting('app.is_platform_admin', true) = 'true'
    OR current_setting('app.payment_writer', true) = 'true');
CREATE POLICY org_financial_entries_owner_select ON organization_financial_entries FOR SELECT
  USING (organization_id = NULLIF(current_setting('app.organization_id', true), '')::uuid
    AND (SELECT CASE WHEN current_setting('app.is_platform_admin', true) = 'true'
        OR current_setting('app.payment_writer', true) = 'true' THEN false
      ELSE ev_org_write_allowed(NULLIF(current_setting('app.organization_id', true), '')::uuid,
        'org.reports.finance.read') END));
CREATE POLICY org_financial_entries_posting_insert ON organization_financial_entries FOR INSERT
  WITH CHECK (entry_type IN ('SETTLEMENT', 'REFUND')
    AND current_setting('app.payment_writer', true) = 'true');
CREATE POLICY org_financial_entries_payout_insert ON organization_financial_entries FOR INSERT
  WITH CHECK (entry_type IN ('PAYOUT', 'PAYOUT_REVERSAL')
    AND current_setting('app.is_platform_admin', true) = 'true'
    AND recorded_by_user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);

CREATE POLICY org_statements_internal_select ON organization_statements FOR SELECT
  USING (current_setting('app.is_platform_admin', true) = 'true'
    OR current_setting('app.payment_writer', true) = 'true');
CREATE POLICY org_statements_owner_select ON organization_statements FOR SELECT
  USING (organization_id = NULLIF(current_setting('app.organization_id', true), '')::uuid
    AND (SELECT CASE WHEN current_setting('app.is_platform_admin', true) = 'true'
        OR current_setting('app.payment_writer', true) = 'true' THEN false
      ELSE ev_org_write_allowed(NULLIF(current_setting('app.organization_id', true), '')::uuid,
        'org.reports.finance.read') END));
CREATE POLICY org_statements_platform_insert ON organization_statements FOR INSERT
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true'
    AND finalized_by_user_id IS NOT DISTINCT FROM NULLIF(current_setting('app.user_id', true), '')::uuid);

REVOKE ALL ON organization_financial_entries, organization_statements FROM PUBLIC;
GRANT SELECT, INSERT ON organization_financial_entries, organization_statements TO ev_charger_app;
