-- Organization closure edits use the same station-management predicate as creation.
-- Platform Super Admin access remains governed by existing platform policies.
CREATE POLICY org_station_closures_update ON station_closures
FOR UPDATE USING (EXISTS (SELECT 1 FROM stations s WHERE s.id = station_id
  AND ev_org_write_allowed(s.organization_id, 'org.stations.manage')))
WITH CHECK (EXISTS (SELECT 1 FROM stations s WHERE s.id = station_id
  AND ev_org_write_allowed(s.organization_id, 'org.stations.manage')));

CREATE POLICY org_station_closures_delete ON station_closures
FOR DELETE USING (EXISTS (SELECT 1 FROM stations s WHERE s.id = station_id
  AND ev_org_write_allowed(s.organization_id, 'org.stations.manage')));
