-- A station's generated geography is required because latitude and longitude are required.
ALTER TABLE "stations" ALTER COLUMN "location" SET NOT NULL;
