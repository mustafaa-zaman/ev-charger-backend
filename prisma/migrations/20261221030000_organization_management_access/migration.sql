-- Organization management grants are restricted by the service's fixed role map.
INSERT INTO permissions (id, key, description)
SELECT gen_random_uuid(), v.key, v.description FROM (VALUES
  ('org.profile.manage', 'Manage approved organization profile fields'),
  ('org.staff.manage', 'Manage organization membership and station assignments'),
  ('org.billing.manage', 'Manage organization billing overrides'),
  ('org.stations.manage', 'Manage organization stations, hours and closures'),
  ('org.tariffs.manage', 'Manage organization tariffs and assignments'),
  ('org.reservations.policy.manage', 'Manage organization reservation policies'),
  ('org.support.read', 'Read organization support tickets'),
  ('org.support.respond', 'Respond to organization support tickets')
) AS v(key, description) ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r
JOIN (VALUES
  ('OWNER', 'org.profile.manage'), ('OWNER', 'org.staff.manage'),
  ('OWNER', 'org.billing.manage'), ('OWNER', 'org.stations.manage'),
  ('OWNER', 'org.tariffs.manage'), ('OWNER', 'org.reservations.policy.manage'),
  ('OWNER', 'org.support.read'), ('OWNER', 'org.support.respond'),
  ('MANAGER', 'org.stations.manage'), ('MANAGER', 'org.tariffs.manage'),
  ('MANAGER', 'org.reservations.policy.manage'),
  ('MANAGER', 'org.support.read'), ('MANAGER', 'org.support.respond')
) AS grants(role_key, permission_key) ON grants.role_key = r.key
JOIN permissions p ON p.key = grants.permission_key
WHERE r.scope = 'ORGANIZATION' AND r.is_system AND r.organization_id IS NOT NULL
ON CONFLICT DO NOTHING;

-- SECURITY INVOKER preserves the non-owner runtime role and existing RLS.
CREATE FUNCTION ev_org_write_allowed(p_org uuid, p_permission text)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM users u
    JOIN organization_members m ON m.user_id = u.id
    JOIN organizations o ON o.id = m.organization_id
    JOIN roles r ON r.id = m.role_id AND r.organization_id = o.id
    JOIN role_permissions rp ON rp.role_id = r.id
    JOIN permissions p ON p.id = rp.permission_id
    WHERE u.id = NULLIF(current_setting('app.user_id', true), '')::uuid
      AND o.id = p_org
      AND o.id = NULLIF(current_setting('app.organization_id', true), '')::uuid
      AND u.status = 'ACTIVE' AND o.status = 'ACTIVE' AND m.status = 'ACTIVE'
      AND m.access_scope = 'ALL_STATIONS'
      AND r.scope = 'ORGANIZATION' AND r.is_system
      AND r.key IN ('OWNER', 'MANAGER') AND p.key = p_permission
  );
$$;

CREATE POLICY org_station_hours_insert ON station_operating_hours
FOR INSERT WITH CHECK (EXISTS (SELECT 1 FROM stations s WHERE s.id = station_id
  AND ev_org_write_allowed(s.organization_id, 'org.stations.manage')));
CREATE POLICY org_station_hours_update ON station_operating_hours
FOR UPDATE USING (EXISTS (SELECT 1 FROM stations s WHERE s.id = station_id
  AND ev_org_write_allowed(s.organization_id, 'org.stations.manage')))
WITH CHECK (EXISTS (SELECT 1 FROM stations s WHERE s.id = station_id
  AND ev_org_write_allowed(s.organization_id, 'org.stations.manage')));
CREATE POLICY org_station_closures_insert ON station_closures
FOR INSERT WITH CHECK (EXISTS (SELECT 1 FROM stations s WHERE s.id = station_id
  AND ev_org_write_allowed(s.organization_id, 'org.stations.manage')));
CREATE POLICY org_tariff_elements_insert ON tariff_elements
FOR INSERT WITH CHECK (EXISTS (SELECT 1 FROM tariffs t WHERE t.id = tariff_id
  AND ev_org_write_allowed(t.organization_id, 'org.tariffs.manage')));
CREATE POLICY org_tariff_components_insert ON tariff_price_components
FOR INSERT WITH CHECK (EXISTS (SELECT 1 FROM tariff_elements e JOIN tariffs t ON t.id = e.tariff_id
  WHERE e.id = tariff_element_id
  AND ev_org_write_allowed(t.organization_id, 'org.tariffs.manage')));
CREATE POLICY org_support_messages_select ON support_messages
FOR SELECT USING (NOT is_internal AND EXISTS (SELECT 1 FROM support_tickets t
  WHERE t.id = ticket_id AND ev_org_write_allowed(t.organization_id, 'org.support.read')));
CREATE POLICY org_support_messages_insert ON support_messages
FOR INSERT WITH CHECK (NOT is_internal
  AND sender_user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
  AND EXISTS (SELECT 1 FROM support_tickets t WHERE t.id = ticket_id
    AND ev_org_write_allowed(t.organization_id, 'org.support.respond')));
