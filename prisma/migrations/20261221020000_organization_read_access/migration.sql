-- Organization read permissions. Role grants are created only by the audited
-- first-owner assignment transaction, scoped to one organization.
INSERT INTO permissions (id, key, description)
SELECT gen_random_uuid(), v.key, v.description
FROM (VALUES
  ('org.profile.read', 'Read the organization profile'),
  ('org.billing.read', 'Read effective billing settings'),
  ('org.dashboard.read', 'Read the scoped operations dashboard'),
  ('org.staff.read', 'Read organization members and roles'),
  ('org.stations.read', 'Read scoped stations'),
  ('org.chargers.read', 'Read scoped charger status without credentials'),
  ('org.tariffs.read', 'Read scoped tariffs'),
  ('org.reservations.read', 'Read scoped reservations'),
  ('org.sessions.read', 'Read scoped charging sessions'),
  ('org.invoices.read', 'Read organization invoices without customer contact data'),
  ('org.reports.operations.read', 'Read scoped charging and station reports'),
  ('org.reports.finance.read', 'Read organization finance totals')
) AS v(key, description)
ON CONFLICT (key) DO NOTHING;

-- Existing public/customer read policies remain intact. These additive
-- policies expose child rows only through an owned parent record.
CREATE POLICY org_station_hours_select ON station_operating_hours FOR SELECT USING (
  EXISTS (SELECT 1 FROM stations s WHERE s.id = station_id
    AND s.organization_id = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY org_station_closures_select ON station_closures FOR SELECT USING (
  EXISTS (SELECT 1 FROM stations s WHERE s.id = station_id
    AND s.organization_id = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY org_tariff_elements_select ON tariff_elements FOR SELECT USING (
  EXISTS (SELECT 1 FROM tariffs t WHERE t.id = tariff_id
    AND t.organization_id = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY org_tariff_components_select ON tariff_price_components FOR SELECT USING (
  EXISTS (SELECT 1 FROM tariff_elements e JOIN tariffs t ON t.id = e.tariff_id
    WHERE e.id = tariff_element_id
      AND t.organization_id = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY org_invoice_settlements_select ON invoice_settlements FOR SELECT USING (
  EXISTS (SELECT 1 FROM invoices i WHERE i.id = invoice_id
    AND i.organization_id = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY org_credit_notes_select ON credit_notes FOR SELECT USING (
  EXISTS (SELECT 1 FROM invoices i WHERE i.id = invoice_id
    AND i.organization_id = NULLIF(current_setting('app.organization_id', true), '')::uuid));

-- An active member can see only the default row matching that organization's
-- country and currency. No platform settings write policy is added.
CREATE POLICY platform_settings_matching_org_select ON platform_settings FOR SELECT USING (
  EXISTS (
    SELECT 1 FROM organizations o
    JOIN organization_members m ON m.organization_id = o.id
    JOIN users u ON u.id = m.user_id
    WHERE o.id = NULLIF(current_setting('app.organization_id', true), '')::uuid
      AND m.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
      AND o.status = 'ACTIVE' AND m.status = 'ACTIVE' AND u.status = 'ACTIVE'
      AND o.country_code = platform_settings.country_code
      AND o.default_currency = platform_settings.currency
  ));
