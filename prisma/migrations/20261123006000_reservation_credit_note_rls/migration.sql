-- Existing reservation invoices use the existing credit_notes table.
-- Prior customer SELECT-only RLS blocked internal cancellation/no-show credits.
-- Allow only trusted platform transactions to read and issue strictly
-- reservation-linked credit notes; never allow arbitrary customer INSERT.
CREATE POLICY credit_notes_platform_reservation_select
  ON credit_notes FOR SELECT
  USING (
    current_setting('app.is_platform_admin', true) = 'true'
    AND EXISTS (
      SELECT 1 FROM invoices i
      WHERE i.id = credit_notes.invoice_id
        AND i.reservation_id IS NOT NULL
    )
  );

CREATE POLICY credit_notes_platform_reservation_insert
  ON credit_notes FOR INSERT
  WITH CHECK (
    current_setting('app.is_platform_admin', true) = 'true'
    AND amount > 0
    AND (
      credit_note_number LIKE 'RES-CN-%'
      OR credit_note_number LIKE 'RES-NOSHOW-%'
    )
    AND EXISTS (
      SELECT 1 FROM invoices i
      WHERE i.id = credit_notes.invoice_id
        AND i.reservation_id IS NOT NULL
        AND i.currency = credit_notes.currency
        AND i.status IN ('ISSUED','PARTIALLY_PAID')
        AND credit_notes.amount <= i.grand_total
    )
  );

-- Rollback: DROP POLICY credit_notes_platform_reservation_insert ON credit_notes;
--           DROP POLICY credit_notes_platform_reservation_select ON credit_notes;
