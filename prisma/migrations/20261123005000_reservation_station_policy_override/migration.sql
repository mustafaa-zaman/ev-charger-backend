-- Extend the EXISTING reservation_policies; no new business table.
-- NULL station_id means organization default. Station-specific rows override it.
ALTER TABLE reservation_policies
  ADD COLUMN station_id uuid,
  ADD COLUMN slot_minutes integer NOT NULL DEFAULT 30,
  ADD COLUMN reservation_required boolean NOT NULL DEFAULT false,
  ADD COLUMN late_cancellation_fee decimal(20,6) NOT NULL DEFAULT 0,
  ADD COLUMN no_show_fee decimal(20,6) NOT NULL DEFAULT 0;
ALTER TABLE reservation_policies
  ADD CONSTRAINT fk_reservation_policy_station_org
    FOREIGN KEY (station_id, organization_id)
    REFERENCES stations(id, organization_id) ON DELETE RESTRICT;
DROP INDEX uq_reservation_policies_organization_id;
CREATE UNIQUE INDEX reservation_policy_org_default_uq
  ON reservation_policies(organization_id) WHERE station_id IS NULL;
CREATE INDEX ix_reservation_policies_org_station
  ON reservation_policies(organization_id, station_id);
CREATE UNIQUE INDEX reservation_policy_station_override_uq
  ON reservation_policies(station_id) WHERE station_id IS NOT NULL;
ALTER TABLE reservation_policies ADD CONSTRAINT reservation_policy_extended_ck CHECK (
  slot_minutes BETWEEN 5 AND 1440
  AND late_cancellation_fee >= 0 AND no_show_fee >= 0
);
-- Existing rows remain organization defaults. Rollback (only after safely
-- deleting overrides): drop extended check/indexes, restore org unique index,
-- drop station FK, remove the four newly added columns.
