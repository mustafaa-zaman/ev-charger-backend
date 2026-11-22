-- Keep customer invoice-item reads restricted to their own invoices.
-- Internal draft calculation needs to insert line items while in a verified
-- platform-service transaction. No customer can set this trusted RLS context.
CREATE POLICY invoice_items_platform_draft_select
  ON invoice_items FOR SELECT USING (
    current_setting('app.is_platform_admin', true) = 'true'
  );

CREATE POLICY invoice_items_platform_draft_insert
  ON invoice_items FOR INSERT WITH CHECK (
    current_setting('app.is_platform_admin', true) = 'true'
    AND EXISTS (
      SELECT 1 FROM invoices i WHERE i.id = invoice_id AND i.status = 'DRAFT'
    )
  );
