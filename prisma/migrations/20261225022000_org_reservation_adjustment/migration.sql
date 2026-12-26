-- Organization managers may waive their own reservation receivable after
-- org.stations.manage authorization. The existing invoice and credit caps remain.
CREATE POLICY credit_notes_org_reservation_insert ON credit_notes FOR INSERT
  WITH CHECK (
    amount > 0
    AND (credit_note_number LIKE 'RES-CN-%' OR
      credit_note_number LIKE 'RES-NOSHOW-%')
    AND EXISTS (
      SELECT 1 FROM invoices i
      WHERE i.id=credit_notes.invoice_id
        AND i.reservation_id IS NOT NULL
        AND i.currency=credit_notes.currency
        AND i.status IN ('ISSUED','PARTIALLY_PAID')
        AND credit_notes.amount<=i.grand_total
        AND ev_org_write_allowed(i.organization_id,'org.stations.manage')
    )
  );
