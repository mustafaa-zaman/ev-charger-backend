-- Existing coupons are private by default. Public promotion discovery requires
-- an explicit publication flag so active private codes are never advertised.
ALTER TABLE coupons ADD COLUMN is_public boolean NOT NULL DEFAULT false;
CREATE POLICY coupons_public_select ON coupons FOR SELECT USING (
  is_public AND status='ACTIVE' AND valid_from<=now() AND valid_until>now()
  AND EXISTS (SELECT 1 FROM stations s WHERE s.organization_id=coupons.organization_id
    AND ev_public_station_visible(s.id)));
CREATE INDEX coupons_public_valid_idx ON coupons (organization_id, valid_until)
  WHERE is_public AND status='ACTIVE';
