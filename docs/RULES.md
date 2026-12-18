# EV Charging Platform — Project and Engineering Rules

**Status:** Product and engineering rules. Database, Auth/User and customer Vehicle/Station, finance read, review, support, promotion and history APIs are implemented; hardware control, money collection and dashboards remain future work.
**Related:** [Project requirements](PROJECT-DETAILS.md), [architecture](ARCHITECTURE.md), [database](DATABASE.md), [safety](SAFETY.md).

## Scope and architecture

1. Direct charging companies, partners and franchises share organizations, one dashboard model and one NestJS/Fastify modular monolith. No franchise hierarchy, revenue-share module or separate partner backend is implied.
2. Global users can use eligible public stations across organizations. Organization membership and station assignments govern staff access; explicit platform role assignment governs Super Admin access.
3. OCPP-connected direct chargers are initial scope. Separate OCPP 1.6J and 2.0.1 adapters normalize events. OCPI external-network integration is a future stage tied to actual agreements.
4. Use PostgreSQL/PostGIS with Prisma and reviewed native SQL for unsupported database features. No second ORM. Remain cloud-agnostic; no initially mandatory independent gateway, worker, Redis, BullMQ or Kubernetes.
5. Confirmed customer features include map discovery, vehicle profiles, QR/app charging, live status, tariffs, reservations, wallet, supported provider payments, invoices, history, notifications, favorites, reviews, coupons and support. Do not add fleet, subscriptions, franchise commissions, Plug & Charge certificates, V2G or advanced load management without a new approved requirement.
6. The React Native/Expo customer app is separate from the backend. Implemented Auth/User and customer Vehicle/Station discovery HTTP routes use `/api/v1`; future API contracts should be versioned before implementation.

## Database and ownership

1. PostgreSQL is authoritative for sessions, reservations, payments, wallet, invoices and audit evidence. Redis, if introduced, is never authoritative for money or physical session state.
2. Every table needs explicit PK, FKs, nullability, uniqueness, indexes, ownership and retention/deletion behavior. Use composite FKs to enforce organization -> station -> device -> EVSE -> connector identity; RLS and service authorization add defense in depth.
3. Platform role assignments are distinct from organization membership. A station-limited employee needs both an organization permission and station_staff_assignments entry; an organization-wide role can cover all own stations. No employee gains another organization's access by default.
4. Stations store direct country/state/city address fields, ISO country code, latitude, longitude, synchronized PostGIS geography and IANA timezone. Nearby lookup uses spatial indexing, not a city catalog. Current user location need not be persisted.
5. All timestamps use TIMESTAMPTZ in UTC; operating schedules are interpreted in station timezone. Money is fixed precision with explicit currency and documented rounding; no floating-point financial values.
6. Physical charging, payment, wallet and invoice states are separate. Issued invoices, posted ledger entries, meter evidence and audit rows are immutable; corrections use adjustments, credit notes or reversals.
7. Leave high-volume evidence unpartitioned initially. A later PostgreSQL partition design must include partition keys in required unique/primary constraints.
8. Use transactions, row locks, unique/exclusion constraints and idempotency for reservation conflicts, active sessions, wallet debits, provider captures, invoice allocations and refunds.
9. Transactional outbox events are written with critical domain changes. Internal background processing must have durable retry/error visibility; never rely on an in-memory fire-and-forget task for payment-critical work.

## OCPP and charging

1. Authenticate charger identity over WSS/TLS and map it to exactly one registered device. Validate version-specific frames, limits, sequence and correlation.
2. A QR code only identifies a registered resource; server-side user, station, connector, tariff, capability and funding checks authorize charging.
3. Start command acknowledgement does not mean CHARGING; a charger transaction event confirms it. Stop acknowledgement does not mean COMPLETED; final transaction/meter evidence confirms it.
4. Lock or fence active EVSE operations; deduplicate commands and accepted evidence. A disconnect, timeout or delayed message must not create a duplicate session or unsupported availability claim.
5. Preserve timestamped meter readings with units and raw source references. Validate plausibility, continuity and duplicates; flag anomalies for reconciliation without rewriting evidence.
6. Availability is based on connector status plus device freshness. Disconnected/stale equipment is UNKNOWN. Only advertise reservations, remote start/stop and metering actually supported by the device.
7. Every new charging session requires live backend authorization for the customer and exact charging port under the applicable reservation, funding and billing rules. Keep offline starts disabled. Treat local RFID and cached credentials as identity evidence subject to the same online checks. After reconnect, accept delayed evidence only for a verified, previously authorized transaction under the existing recovery rules.
8. GroupId and Master Pass are online-only and never bypass online start authorization (no wallet balance check exists yet; billing is deferred to an unpaid invoice). Master Pass tokens live only in the `masterPass` charger capability, with a mandatory expiry; provision them in production only through an approved owner procedure. Charger-held customer information requires tenant and subject verification, restricted access and an approved retention policy.

## Map, reservation and pricing

1. Query stations.location with PostGIS ST_DWithin and a GiST index. Apply public/active visibility, optional country, compatible connector, power, opening hours, availability and tariff filters. Return one marker per station and genuine geographic distance in meters.
2. Do not invent price, road distance, battery percentage or partner capabilities. A price estimate must be labeled as such; routing time comes from a routing provider.
3. Reservation uses one operator policy, charger capability and a defined EVSE/time interval. PostgreSQL exclusion constraints prevent overlapping confirmed/active bookings. PENDING is never represented as confirmed. Preserve the applied policy snapshot and trace fees/refunds.
4. Tariff applicability has a documented authorization/start point. Preserve an immutable session tariff/tax snapshot, and apply documented steps, rounding and applicable local rules.

## Payments, wallet and billing

1. Use permitted payment providers for cards and region-available methods such as UPI. Do not store card PAN, CVV, UPI PIN or provider secrets.
2. Payment intent, provider attempt/capture, wallet transaction, refund, invoice settlement and financial ledger posting are distinct records. A wallet debit is not a provider payment.
3. Verify/deduplicate incoming provider webhooks before financial effects. Idempotent retries must not duplicate capture, top-up, wallet debit, refund or invoice issuance.
4. Lock wallet/source/invoice rows when posting and allocating. Wallet balances cannot go negative; balanced postings and immutable movements are authoritative. An invoice may have multiple settlement sources, each explicitly linked and capped by source and invoice amount.
5. Physically completed charging remains completed after payment failure. Invoice/payment statuses represent the outstanding financial work. Refunds, credit notes and adjustments remain traceable to original records.
6. Taxes and invoice fields vary by jurisdiction; do not hard-code one country, currency, timezone or payment provider.

## Security and operations

1. Apply [SAFETY.md](SAFETY.md): authenticated actions, user ownership, platform/organization/station scope, OTP throttling, secure sessions, charger credentials, webhook signatures, encryption, input validation, audit and backup/restore.
2. Use least-privilege runtime DB roles and RLS without owner/superuser bypass. Test cross-user, cross-organization and station-restricted denials.
3. Bound map radius, pagination, WebSocket frames, API traffic and retries. Redact PII/secrets from logs. Expose health/metrics without privileged data.
4. Confirm hardware behavior, payment capabilities, tax treatment, wallet policy, partner agreements and retention before relevant launch workflows. Do not treat planned future OCPI as implemented.

## Review gate

Before implementing another domain, review these documents for matching scope, names, API boundaries and database invariants. Do not treat a documented future workflow as implemented.
