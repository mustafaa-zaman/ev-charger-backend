-- Public discovery made these child tables read-only for ordinary app sessions.
-- Configuration writes need the same transaction-local verified platform role
-- already required by the Super Admin controllers.
CREATE POLICY station_hours_platform_admin_select ON station_operating_hours
  FOR SELECT USING (current_setting('app.is_platform_admin', true) = 'true');
CREATE POLICY station_hours_platform_admin_insert ON station_operating_hours
  FOR INSERT WITH CHECK (current_setting('app.is_platform_admin', true) = 'true');
CREATE POLICY station_hours_platform_admin_update ON station_operating_hours
  FOR UPDATE USING (current_setting('app.is_platform_admin', true) = 'true')
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true');

CREATE POLICY station_closures_platform_admin_select ON station_closures
  FOR SELECT USING (current_setting('app.is_platform_admin', true) = 'true');
CREATE POLICY station_closures_platform_admin_insert ON station_closures
  FOR INSERT WITH CHECK (current_setting('app.is_platform_admin', true) = 'true');

CREATE POLICY tariff_elements_platform_admin_select ON tariff_elements
  FOR SELECT USING (current_setting('app.is_platform_admin', true) = 'true');
CREATE POLICY tariff_elements_platform_admin_insert ON tariff_elements
  FOR INSERT WITH CHECK (current_setting('app.is_platform_admin', true) = 'true');

CREATE POLICY tariff_components_platform_admin_select ON tariff_price_components
  FOR SELECT USING (current_setting('app.is_platform_admin', true) = 'true');
CREATE POLICY tariff_components_platform_admin_insert ON tariff_price_components
  FOR INSERT WITH CHECK (current_setting('app.is_platform_admin', true) = 'true');
