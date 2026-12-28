-- Existing platform closure policies grant SELECT and INSERT only.
CREATE POLICY station_closures_platform_admin_update ON station_closures
FOR UPDATE USING (current_setting('app.is_platform_admin', true) = 'true')
WITH CHECK (current_setting('app.is_platform_admin', true) = 'true');

CREATE POLICY station_closures_platform_admin_delete ON station_closures
FOR DELETE USING (current_setting('app.is_platform_admin', true) = 'true');
