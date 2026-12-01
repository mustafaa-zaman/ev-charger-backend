-- A credit note is an issued financial adjustment. Prevent several individually
-- valid notes from exceeding the original invoice amount in aggregate.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM credit_notes
    GROUP BY invoice_id
    HAVING SUM(amount) > (SELECT grand_total FROM invoices WHERE id = invoice_id)
  ) THEN
    RAISE EXCEPTION 'Existing credit notes exceed an invoice total; reconcile before migration';
  END IF;
END $$;

CREATE FUNCTION ev_credit_note_cap_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE invoice_total NUMERIC(20,6);
DECLARE credited NUMERIC(20,6);
BEGIN
  SELECT grand_total INTO invoice_total FROM public.invoices
    WHERE id = NEW.invoice_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Credit note invoice does not exist'; END IF;
  SELECT COALESCE(SUM(amount), 0) INTO credited FROM public.credit_notes
    WHERE invoice_id = NEW.invoice_id;
  IF credited + NEW.amount > invoice_total THEN
    RAISE EXCEPTION 'Cumulative credit notes exceed invoice total';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION ev_credit_note_cap_check() FROM PUBLIC;

CREATE TRIGGER credit_note_cap_check BEFORE INSERT ON credit_notes
FOR EACH ROW EXECUTE FUNCTION ev_credit_note_cap_check();
CREATE TRIGGER credit_note_immutable BEFORE UPDATE OR DELETE ON credit_notes
FOR EACH ROW EXECUTE FUNCTION ev_reject_change();
