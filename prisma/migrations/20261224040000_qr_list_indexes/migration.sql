CREATE INDEX "ix_qr_codes_created_at_id" ON "qr_codes"("created_at" DESC, "id" ASC);
CREATE INDEX "ix_qr_codes_station_id_created_at_id" ON "qr_codes"("station_id", "created_at" DESC, "id" ASC);
