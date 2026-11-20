-- Expose only the two counts needed to validate a published coupon. The caller
-- cannot read other customers' redemption rows through its RLS context.
CREATE FUNCTION public.ev_public_coupon_redemption_counts(p_coupon_id uuid, p_organization_id uuid)
RETURNS TABLE(total_count bigint, user_count bigint)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT count(r.id), count(r.id) FILTER (
    WHERE r.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid)
  FROM public.coupons AS c
  LEFT JOIN public.coupon_redemptions AS r
    ON r.coupon_id = c.id AND r.organization_id = c.organization_id
  WHERE c.id = p_coupon_id AND c.organization_id = p_organization_id
    AND c.is_public AND c.status = 'ACTIVE'
    AND c.valid_from <= now() AND c.valid_until > now()
    AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.stations AS s
      WHERE s.organization_id = c.organization_id
        AND public.ev_public_station_visible(s.id)
    )
  HAVING count(c.id) > 0
$$;

REVOKE ALL ON FUNCTION public.ev_public_coupon_redemption_counts(uuid, uuid) FROM PUBLIC;
-- Grant EXECUTE only to the runtime role in deployment setup. Never grant
-- direct cross-user SELECT on coupon_redemptions.
