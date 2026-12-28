-- Platform finance oversight needs all existing invoice credits to calculate
-- the outstanding amount; the older platform policy covered reservations only.
CREATE POLICY credit_notes_platform_admin_select ON credit_notes
FOR SELECT USING (current_setting('app.is_platform_admin', true) = 'true');
