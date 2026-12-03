-- Additive country/currency defaults. No defaults are seeded: missing price fails closed.
CREATE TABLE platform_settings (
  id uuid PRIMARY KEY,
  country_code char(2) NOT NULL,
  currency char(3) NOT NULL,
  charging_rate_per_kwh numeric(20,6),
  deferred_billing_enabled boolean,
  reservation_enabled boolean,
  reservation_required boolean,
  slot_minutes integer,
  max_duration_minutes integer,
  max_advance_days integer,
  grace_period_minutes integer,
  cancellation_cutoff_minutes integer,
  no_show_behavior varchar(30),
  no_show_fee numeric(20,6),
  reservation_fee numeric(20,6),
  cancellation_fee numeric(20,6),
  tax_rate numeric(7,4),
  tax_inclusive boolean,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT uq_platform_settings_country_currency UNIQUE (country_code,currency),
  CONSTRAINT platform_settings_country_ck CHECK (country_code ~ '^[A-Z]{2}$'),
  CONSTRAINT platform_settings_currency_ck CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT platform_settings_rate_ck CHECK (charging_rate_per_kwh IS NULL OR charging_rate_per_kwh >= 0),
  CONSTRAINT platform_settings_reservation_fee_ck CHECK (reservation_fee IS NULL OR reservation_fee >= 0),
  CONSTRAINT platform_settings_slot_ck CHECK (slot_minutes IS NULL OR (slot_minutes > 0 AND 60 % slot_minutes = 0)),
  CONSTRAINT platform_settings_duration_ck CHECK (max_duration_minutes IS NULL OR max_duration_minutes > 0),
  CONSTRAINT platform_settings_advance_ck CHECK (max_advance_days IS NULL OR max_advance_days > 0),
  CONSTRAINT platform_settings_grace_ck CHECK (grace_period_minutes IS NULL OR grace_period_minutes >= 0),
  CONSTRAINT platform_settings_cutoff_ck CHECK (cancellation_cutoff_minutes IS NULL OR cancellation_cutoff_minutes >= 0),
  CONSTRAINT platform_settings_no_show_ck CHECK (no_show_behavior IS NULL OR no_show_behavior IN ('EXPIRE','RETAIN_FEE','CREDIT')),
  CONSTRAINT platform_settings_no_show_fee_ck CHECK (no_show_fee IS NULL OR no_show_fee >= 0),
  CONSTRAINT platform_settings_cancellation_fee_ck CHECK (cancellation_fee IS NULL OR cancellation_fee >= 0),
  CONSTRAINT platform_settings_tax_ck CHECK (tax_rate IS NULL OR (tax_rate >= 0 AND tax_rate <= 1))
);

ALTER TABLE organization_settings
  ADD COLUMN default_tariff_id uuid,
  ADD COLUMN charging_rate_per_kwh numeric(20,6),
  ADD COLUMN deferred_billing_enabled boolean,
  ADD COLUMN reservation_enabled_override boolean,
  ADD COLUMN reservation_required_override boolean,
  ADD COLUMN reservation_fee_override numeric(20,6),
  ADD COLUMN cancellation_fee_override numeric(20,6),
  ADD COLUMN tax_rate_override numeric(7,4),
  ADD COLUMN tax_inclusive_override boolean;

-- Preserve existing reservation availability; resetting the override to NULL
-- is an explicit Admin action that opts an organization into inheritance.
UPDATE organization_settings SET reservation_enabled_override=reservation_enabled;

ALTER TABLE organization_settings ADD CONSTRAINT fk_organization_settings_default_tariff_org
  FOREIGN KEY (default_tariff_id, organization_id)
  REFERENCES tariffs(id, organization_id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE organization_settings ADD CONSTRAINT organization_settings_rate_override_ck
  CHECK (charging_rate_per_kwh IS NULL OR charging_rate_per_kwh >= 0);
ALTER TABLE organization_settings ADD CONSTRAINT organization_settings_reservation_fee_override_ck
  CHECK (reservation_fee_override IS NULL OR reservation_fee_override >= 0);
ALTER TABLE organization_settings ADD CONSTRAINT organization_settings_cancellation_fee_override_ck
  CHECK (cancellation_fee_override IS NULL OR cancellation_fee_override >= 0);
ALTER TABLE organization_settings ADD CONSTRAINT organization_settings_tax_override_ck
  CHECK (tax_rate_override IS NULL OR (tax_rate_override >= 0 AND tax_rate_override <= 1));
CREATE INDEX ix_organization_settings_default_tariff_id ON organization_settings(default_tariff_id)
  WHERE default_tariff_id IS NOT NULL;

ALTER TABLE platform_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON platform_settings FROM PUBLIC;
CREATE POLICY platform_settings_admin_select ON platform_settings FOR SELECT
  USING (current_setting('app.is_platform_admin', true) = 'true');
CREATE POLICY platform_settings_admin_insert ON platform_settings FOR INSERT
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true');
CREATE POLICY platform_settings_admin_update ON platform_settings FOR UPDATE
  USING (current_setting('app.is_platform_admin', true) = 'true')
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true');
CREATE POLICY platform_settings_admin_delete ON platform_settings FOR DELETE
  USING (current_setting('app.is_platform_admin', true) = 'true');
