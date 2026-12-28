ALTER TABLE platform_settings
  ADD COLUMN max_unpaid_charging_sessions integer NOT NULL DEFAULT 2,
  ADD CONSTRAINT platform_settings_max_unpaid_charging_sessions_ck
    CHECK (max_unpaid_charging_sessions BETWEEN 1 AND 100);

INSERT INTO platform_settings (id, country_code, currency)
SELECT gen_random_uuid(), country_code, default_currency
FROM organizations
GROUP BY country_code, default_currency
ON CONFLICT (country_code, currency) DO NOTHING;

CREATE FUNCTION ev_ensure_organization_platform_setting() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO platform_settings (id, country_code, currency)
  VALUES (gen_random_uuid(), NEW.country_code, NEW.default_currency)
  ON CONFLICT (country_code, currency) DO NOTHING;
  RETURN NEW;
END;
$$;

CREATE TRIGGER organization_platform_setting
AFTER INSERT ON organizations
FOR EACH ROW EXECUTE FUNCTION ev_ensure_organization_platform_setting();
