-- Boolean-only eligibility check. The function owner reads organization state without
-- granting customer queries access to private organization rows or settings.
CREATE FUNCTION ev_public_station_visible(p_station_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM stations s
    JOIN organizations o ON o.id = s.organization_id
    LEFT JOIN organization_settings os ON os.organization_id = o.id
    WHERE s.id = p_station_id AND s.is_public AND s.status = 'ACTIVE'
      AND o.status = 'ACTIVE' AND COALESCE(os.public_station_listing, true)
  )
$$;

DROP POLICY stations_public_read ON stations;
CREATE POLICY stations_public_read ON stations FOR SELECT USING (ev_public_station_visible(id));
DROP POLICY charging_devices_public_read ON charging_devices;
CREATE POLICY charging_devices_public_read ON charging_devices FOR SELECT USING (ev_public_station_visible(station_id));
DROP POLICY evses_public_read ON evses;
CREATE POLICY evses_public_read ON evses FOR SELECT USING (ev_public_station_visible(station_id));
DROP POLICY connectors_public_read ON connectors;
CREATE POLICY connectors_public_read ON connectors FOR SELECT USING (ev_public_station_visible(station_id));

ALTER TABLE vehicles ENABLE ROW LEVEL SECURITY;
CREATE POLICY vehicles_own_select ON vehicles FOR SELECT USING (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);
CREATE POLICY vehicles_own_insert ON vehicles FOR INSERT WITH CHECK (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);
CREATE POLICY vehicles_own_update ON vehicles FOR UPDATE USING (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid) WITH CHECK (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);
ALTER TABLE vehicle_connectors ENABLE ROW LEVEL SECURITY;
CREATE POLICY vehicle_connectors_own_select ON vehicle_connectors FOR SELECT USING (EXISTS (SELECT 1 FROM vehicles v WHERE v.id=vehicle_id AND v.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid));
CREATE POLICY vehicle_connectors_own_insert ON vehicle_connectors FOR INSERT WITH CHECK (EXISTS (SELECT 1 FROM vehicles v WHERE v.id=vehicle_id AND v.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid));
CREATE POLICY vehicle_connectors_own_delete ON vehicle_connectors FOR DELETE USING (EXISTS (SELECT 1 FROM vehicles v WHERE v.id=vehicle_id AND v.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid));

ALTER TABLE user_favorite_stations ENABLE ROW LEVEL SECURITY;
CREATE POLICY favorites_own_select ON user_favorite_stations FOR SELECT USING (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid AND ev_public_station_visible(station_id));
CREATE POLICY favorites_own_insert ON user_favorite_stations FOR INSERT WITH CHECK (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid AND ev_public_station_visible(station_id));
CREATE POLICY favorites_own_delete ON user_favorite_stations FOR DELETE USING (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE station_operating_hours ENABLE ROW LEVEL SECURITY;
CREATE POLICY station_hours_public_read ON station_operating_hours FOR SELECT USING (ev_public_station_visible(station_id));
ALTER TABLE station_closures ENABLE ROW LEVEL SECURITY;
CREATE POLICY station_closures_public_read ON station_closures FOR SELECT USING (ev_public_station_visible(station_id));
ALTER TABLE station_media ENABLE ROW LEVEL SECURITY;
CREATE POLICY station_media_public_read ON station_media FOR SELECT USING (ev_public_station_visible(station_id));
ALTER TABLE station_amenities ENABLE ROW LEVEL SECURITY;
CREATE POLICY station_amenities_public_read ON station_amenities FOR SELECT USING (ev_public_station_visible(station_id));

-- Pricing children and assignments become readable only where the active public
-- tariff applies to an eligible public station. Organization and tax data stay private.
CREATE POLICY tariff_assignments_public_read ON tariff_assignments FOR SELECT USING (
  EXISTS (SELECT 1 FROM tariffs t WHERE t.id=tariff_id AND t.is_public AND t.status='ACTIVE'
    AND (t.valid_from IS NULL OR t.valid_from <= now()) AND (t.valid_to IS NULL OR t.valid_to > now()))
  AND (
    (station_id IS NOT NULL AND ev_public_station_visible(station_id))
    OR (evse_id IS NOT NULL AND EXISTS (SELECT 1 FROM evses e WHERE e.id=evse_id AND ev_public_station_visible(e.station_id)))
    OR (connector_id IS NOT NULL AND EXISTS (SELECT 1 FROM connectors c WHERE c.id=connector_id AND ev_public_station_visible(c.station_id)))
    OR (station_id IS NULL AND evse_id IS NULL AND connector_id IS NULL AND
      EXISTS (SELECT 1 FROM stations s WHERE s.organization_id=tariff_assignments.organization_id AND ev_public_station_visible(s.id)))
  )
);
ALTER TABLE tariff_elements ENABLE ROW LEVEL SECURITY;
CREATE POLICY tariff_elements_public_read ON tariff_elements FOR SELECT USING (
  EXISTS (SELECT 1 FROM tariffs t WHERE t.id=tariff_id AND t.is_public AND t.status='ACTIVE'
    AND (t.valid_from IS NULL OR t.valid_from <= now()) AND (t.valid_to IS NULL OR t.valid_to > now()))
);
ALTER TABLE tariff_price_components ENABLE ROW LEVEL SECURITY;
CREATE POLICY tariff_components_public_read ON tariff_price_components FOR SELECT USING (
  EXISTS (SELECT 1 FROM tariff_elements e WHERE e.id=tariff_element_id)
);

CREATE INDEX stations_public_name_idx ON stations (name, id) WHERE is_public AND status='ACTIVE';
CREATE INDEX tariff_assignments_station_idx ON tariff_assignments (station_id, priority) WHERE station_id IS NOT NULL;
CREATE INDEX tariff_assignments_evse_idx ON tariff_assignments (evse_id, priority) WHERE evse_id IS NOT NULL;
CREATE INDEX tariff_assignments_connector_idx ON tariff_assignments (connector_id, priority) WHERE connector_id IS NOT NULL;
