# Customer Vehicle and Station Discovery API

**Status:** Implemented customer read and ownership endpoints. Base path: `/api/v1`. All normal REST responses use `{ "success": true, "message": "Operation successful", "data": ... }`; errors use `{ "success": false, "message": "...", "data": null, "error": { "code": "..." } }` with the matching HTTP status. Paginated results add `meta: { page, limit, total, totalPages }`. Public fields use camelCase. Swagger is available at `/api/docs` when enabled.

## Vehicles (bearer JWT required)

| Method | Path | Action |
| --- | --- | --- |
| GET | `/vehicles` | List my active vehicles; `page`, `limit`, `sortBy=createdAt\|brand`, `sortOrder=asc\|desc` |
| POST | `/vehicles` | Add vehicle (201) |
| GET | `/vehicles/:id` | Get my active vehicle |
| PATCH | `/vehicles/:id` | Update my vehicle |
| DELETE | `/vehicles/:id` | Remove from active list (200, `data: null`) |
| PATCH | `/vehicles/:id/default` | Set or unset default via `{ "isDefault": true\|false }` |

Create requires `brand` and `model`; optional fields are `modelYear`, `registrationNumber`, `nickname`, `batteryCapacityKwh` (decimal string), `vehicleImageUrl` and `connectors: [{ connectorStandard, chargingType: "AC"|"DC" }]`. These connectors are user-declared preferences, not verified manufacturer specifications or a guarantee of compatibility. Updates replace connectors only when `connectors` is supplied. Removal marks a vehicle inactive so related history can remain. Cross-user or inactive lookups return `VEHICLE_NOT_FOUND` (404). Duplicate connector declarations return `INVALID_VEHICLE_CONNECTORS` (400). Only one active default vehicle can exist per user.

## Public station discovery (no login required)

| Method | Path | Action |
| --- | --- | --- |
| GET | `/stations` | Search and page eligible public stations |
| GET | `/stations/nearby` | Geographic radius search, nearest first |
| GET | `/stations/:id` | Details, address, hours, media and amenities |
| GET | `/stations/:id/chargers` | Charger, EVSE and connector hierarchy |
| GET | `/stations/:id/connectors` | Flattened connectors with EVSE/device IDs |
| GET | `/stations/:id/availability` | Recorded availability summary |
| GET | `/stations/:id/tariffs` | Currently valid public tariff components |

`/stations` supports `q` (station name or city), `countryCode` (two uppercase letters), `connectorStandard`, `minPowerKw`, `sortBy=name|createdAt`, `sortOrder=asc|desc`, `page` and `limit`. `/stations/nearby` also requires `latitude` and `longitude`, with optional `radiusMeters` (100–50,000; default 10,000); it always sorts by geographic distance. Pagination defaults to page 1, limit 20, max limit 100. `distanceMeters` is a PostGIS geographic distance, not road distance. Example: `GET /api/v1/stations/nearby?latitude=28.6139&longitude=77.2090&radiusMeters=10000&page=1`.

Only public ACTIVE stations belonging to ACTIVE organizations with public listing enabled are visible. Private/ineligible IDs return `STATION_NOT_FOUND` (404). No organization settings, credentials or private tariff fields are serialized. Charger/connector state is `UNKNOWN` when the last heartbeat or connector status is older than five minutes or absent; this is a freshness rule over stored evidence, not a live charger probe. An active closure makes the availability summary `UNAVAILABLE`. No estimated price, driving time or battery state is fabricated. Pricing returns assignment scope and unit components as decimal strings, ISO currency and `priceKind: "UNIT_COMPONENTS"`, `estimate: false`; callers must interpret tariff restrictions and priority before a charge. Fixed/variable components are represented by their actual `componentType`, `unit`, `stepSize` and `pricePerUnit` fields.

## Favorites (bearer JWT required)

| Method | Path | Action |
| --- | --- | --- |
| GET | `/stations/favorites` | My visible favorites; `page`, `limit` |
| POST | `/stations/:id/favorite` | Idempotently add an eligible station (201) |
| DELETE | `/stations/:id/favorite` | Idempotently remove my favorite (200) |

Station detail includes `isFavorite: true|false` when a valid bearer token is supplied and `null` for anonymous calls. Invalid supplied tokens fail with 401. Favorites are user scoped by service checks and PostgreSQL RLS; favorites for stations that later become private/inactive are not listed. Add/remove responses contain `{ "stationId": "...", "isFavorite": true|false }`.

## Verification

Run `npx prisma validate`, `npm run typecheck`, `npm run build`, `npm run test:auth`, `npm run test:charging`. The CI workflow migrates a disposable PostGIS database and runs `DB_VERIFY_DATABASE=ev_charger_customer_verify npx tsx scripts/verify-customer-http.ts` with customer HTTP/RLS fixtures. The script must only target an isolated disposable database. Organization dashboards, charger control, charging APIs, payment/reservation APIs, OCPP and OCPI remain future work.
