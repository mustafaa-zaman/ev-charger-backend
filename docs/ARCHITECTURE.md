# EV Charging Platform — Backend Architecture

**Status:** Customer, Super Admin and organization/CPO APIs, OCPP 1.6J/2.0.1 transport and command/evidence processing, reservation booking, deferred billing, invoices, wallet settlement and Razorpay checkout are implemented and simulator/database tested. Physical charger interoperability, live provider validation and deployment activation require separate evidence. Google is the enabled social provider; Apple/Facebook and OCPI remain future work.
**Related:** [Project requirements](PROJECT-DETAILS.md), [database](DATABASE.md), [rules](RULES.md), [safety](SAFETY.md).

## Product and ownership model

The product uses the same codebase in independent country-specific installations. Each country has its own VPS, backend instance and database; there is no cross-country routing, synchronization or shared database. The customer frontend is a Next.js installable PWA. Within each installation, direct charging companies, franchises and direct partners use the same organizations model, backend, OCPP integration and tenant boundaries. An employee can belong to several organizations, with separate access in each; station-limited employees can operate assigned stations only. Customers are users of their installation and can charge across its eligible public organizations.

Independent external networks run their own backend. Their future OCPI or agreed integration is distinct from a direct organization and is not part of the initial database schema. UPI is available only in markets/providers that support it; cards and other payment methods are provider-dependent. Each country's currency, tax, timezone and supported payment provider use existing configuration. Configuration changes affect future applicable transactions; finalized invoices and captured tax snapshots retain their original values.

## Initial architectural decisions

| Concern | Decision |
|---|---|
| Backend | One Node.js, TypeScript, NestJS application with Fastify adapter |
| Structure | Modular monolith; business domains are modules, not separate services |
| Data | PostgreSQL + PostGIS; Prisma ORM plus reviewed native SQL for spatial, exclusion, partial-index and RLS features |
| Charger connectivity | Internal isolated OCPP module with separate OCPP 1.6J and 2.0.1 adapters |
| Async work | Durable database transactions/outbox for critical work; internal background processing initially |
| Redis/BullMQ | Introduce only when workload/retry needs justify them; never money/session source of truth |
| Realtime | Authenticated API WebSocket or SSE for live session updates |
| Payments | Provider abstraction for region-appropriate UPI/cards, verified webhooks and reconciliation |
| Files | External object storage through a provider-neutral interface |
| Deployment | One VPS, backend and database per country, using the same codebase and existing environment/settings; container-ready packaging and connection pooling |

## Current source layout

```text
src/
  config/              environment configuration
  common/              shared response DTOs, interceptor and exception filter
  database/            global Prisma module and service
  integrations/social/ Google identity-token verifier
  modules/
    auth/               OTP, sessions, guards and Auth HTTP API
    users/              profile and session-management HTTP API
    vehicles/           owned vehicle profiles and declared connectors
    stations/           public discovery, availability, tariffs and favorites
    wallet/             owned balance and transaction reads
    payments/           provider checkout, verification, webhook reconciliation and history
    invoices/           owned invoice reads, PDF rendering and email outbox
    reviews/            moderated station reviews
    support/            customer tickets and messages
    promotions/         published offers and coupon checks
    reservations/       booking, cancellation, slots and owned history
    admin/              explicit platform-role oversight, moderation and reports
    health/             liveness and readiness HTTP API
    charging/           protocol-neutral contract, simulator and owned history reads
    ocpp/               WebSocket transport, device persistence, 1.6J/2.0.1 status adapters
  app.module.ts
  main.ts
```

Feature-specific guards, DTOs and stores remain with their owning module. Shared HTTP behavior lives in `common/`. Prisma models and migrations remain under the repository-level `prisma/` directory. Customer charging start/stop and reservation booking/cancellation use the implemented OCPP command and evidence flows.

Auth/User, customer and admin routes use global JWT protection with explicit public discovery route metadata, stable business error codes and camelCase HTTP fields. Admin routes require an active explicit system SUPER_ADMIN platform role, verified in the same transaction as the platform RLS context. Google account linking requires both an authenticated existing session and a verified Google ID token; email equality alone never links identities. OTP consumption and account creation commit together. Public station RLS reads only eligible ACTIVE listings across organizations; organization settings and private rows stay scoped. See [customer API contract](CUSTOMER-API.md) and [Admin API](ADMIN-API.md).

Persistent OCPP WebSocket connections initially terminate in the same backend process. Its charger identity, command-routing and normalized-event interfaces must allow later extraction into an independent gateway without rewriting charging business rules. A DB connection_status field is a current-state projection; it cannot route commands across several gateway instances. If multi-instance gateway scaling is needed, introduce a fenced ephemeral connection registry and reconciliation then.

The current OCPP gateway owns socket upgrades, authentication and frame dispatch. `ocpp16.adapter.ts` and `ocpp201.adapter.ts` map version-specific status payloads into common evidence. `ocpp-device.repository.ts` owns charger and connector database reads/writes. This separation does not imply that transaction or command handlers are implemented.

OCPP is the first external integration priority. OCPP 1.6J and 2.0.1 have distinct message and transaction semantics; actual support may be staged against validated hardware and simulators. OCPI remains a planned future integration boundary, not an initial roaming implementation.

## Logical boundaries

- Identity: OTP, verified login, rotating sessions and user ownership.
- Organization access: platform roles, organization membership, role permissions and station staff assignments. Global platform authority never follows automatically from organization membership.
- Stations and hardware: geospatial search, station content, device/EVSE/connector identity, capability and fresh availability.
- OCPP: authenticated charger connections, version-specific validation and adapters, heartbeats, status, commands, transactions, meter evidence and basic diagnostics.
- Charging: authorization, QR resolution, physical session state machine, idempotency and reconciliation.
- Reservations: operator policy, charger capability, EVSE-level booking and exclusion constraints.
- Pricing and finance: tariffs and snapshots, region-aware tax, provider payments, wallet posting, invoice settlement and refunds.
- Organization finance: commission rate, organization earnings, monthly statements and records of manual bank payouts.
- Customer services: vehicles, favorites, reviews, promotions, notifications and support.
- Future external networks: a clean OCPI/partner API interface for location, tariff, capability, session and CDR exchange once an agreement exists.

Modules expose explicit business interfaces. Transactions enforce cross-module invariants for charging, reservation and money; a module cannot directly edit another domain's authoritative state.

## Core flows

### Nearby stations

1. App sends current or manually chosen coordinates, bounded radius and filters. It need not save a live location in a user profile.
2. API uses PostGIS ST_DWithin on stations.location with a GiST index; filters eligible public/active stations and optional country, connector and power criteria.
3. The station list returns one marker per station and geographic distance; separate details, connector, availability and tariff endpoints return their respective data.
4. Availability uses stored connector/EVSE state, a recent device heartbeat, and accepted connector status received on the current WebSocket connection. Charger timestamps order physical status against transaction end; server receipt time establishes connection freshness despite charger clock skew. An out-of-order or replayed status cannot refresh the accepted connector state. Unknown status and controller faults block new starts. The tariff endpoint returns actual currently valid public unit components and effective configured organization/platform rates without inventing a price estimate. New charging uses connector, EVSE, station, organization default, then matching platform country/currency pricing. Nullable organization overrides inherit dynamically; immutable session snapshots preserve historical amounts.
5. App requests station details and directions separately. Road distance/time require a routing provider.

The station_availability read model is deferred until measured map-query cost justifies it.

### Direct OCPP charging

The protocol-neutral command/evidence boundary and state transitions are defined in [CHARGING-CONTRACT.md](CHARGING-CONTRACT.md). Customer charging APIs call the charging service, which dispatches through the simulator or version-specific OCPP adapter without changing the customer route contract.

The isolated OCPP 1.6J multi-EVSE simulator topology models separate Admin API EVSE/connector rows on one charger. OCPP 1.6J StatusNotification itself carries only a charger-wide connectorId, so real hardware must use unambiguous connector numbers; the simulator's EVSE labels do not imply that a physical 1.6J charger transmits EVSE IDs.

Scan QR or select resource -> validate user, station, connector, capability, tariff, reservation and billing configuration -> create authorization, pending session and durable outbox event in one DB transaction -> route version-specific command to the authenticated charger -> record command acknowledgement -> wait for charger transaction evidence -> enter CHARGING -> ingest timestamped meter values -> receive final transaction/meter evidence -> enter COMPLETED -> calculate from immutable tariff snapshot -> issue a deferred invoice -> let the customer settle it from the wallet or a supported gateway amount. Payment status never changes a physically completed charging session.

Command acceptance never proves physical start or stop. Reconnects, timeouts, duplicate and delayed messages need idempotent processing and an explicit unresolved/reconciliation path. A completed physical session stays completed even when payment fails.

For a confirmed booking, the command request creates a pending charging session while the reservation remains CONFIRMED. Verified physical start changes both records atomically. A definitive rejected or proven never-sent start releases only the failed session; its authorization expires and the booking credential remains usable only while still valid. An ambiguous sent command remains fenced until physical evidence or operator reconciliation. Workers filter processed history in PostgreSQL and durably defer unresolvable meter/invoice candidates so they cannot monopolize bounded batches.

### Reservations

Use the organization's reusable policy, station availability and actual charger reservation capability. Lock/validate the EVSE and time interval; PostgreSQL exclusion constraint prevents overlapping confirmed/active bookings. Preserve applied policy snapshot on the booking. Mark confirmed only after required hardware acknowledgement; expiry/cancellation/no-show update status and any financial effects through traceable records.

### Finance

Provider payment intents and attempts are separate from wallet transactions. Verify incoming payment webhook signatures and deduplicate provider events. Wallet debits use transaction locks, nonnegative balance checks and immutable balanced postings. Invoice settlements explicitly reference either a captured provider payment or a posted wallet debit; multiple allocations may fund one invoice. Refunds and credit notes preserve original records. Payment, billing and physical charging statuses stay separate.

The transaction that settles or refunds an invoice also posts the organization's earnings entry, so either both exist or neither does. PostgreSQL triggers calculate tax and commission from the invoice snapshot. An interval worker closes completed months under a per-organization advisory lock, so several backend instances can run it safely. The backend records bank transfers that an administrator made; it never moves money to an organization. See [organization finance](ORGANIZATION-FINANCE.md).

## Data and reliability rules

PostgreSQL is authoritative for charging, reservation and financial facts. The schema uses real composite FKs for organization/station/device/EVSE/connector ownership, RLS as defense in depth, unique active-resource constraints, reservation exclusion constraints, idempotency keys and audit logs. Transactional outbox rows are committed with critical state changes; internal processing must retry and expose failures durably. Fire-and-forget in-memory tasks are not suitable for payment-critical work.

Customer Prisma work uses `PrismaService.withRlsContext`; organization work uses `withOrganizationTransaction` to verify active membership and the required permission, while platform work uses `withVerifiedPlatformTransaction` to verify the Super Admin role. These interactive transactions set RLS context with transaction-local `set_config(..., true)` calls and pass only the transaction client to the callback. Commit or rollback clears context before the connection returns to the pool. Station assignments still require action-specific checks. Custom settings are writable by a role with arbitrary SQL execution, so prevent SQL injection and treat RLS as defense in depth.

Meter readings, charging events and raw accepted OCPP evidence remain available according to agreed retention. High-volume tables start unpartitioned. Partitioning, read models, Redis/BullMQ, separate workers and a separate OCPP gateway are scaling decisions based on actual workload, not initial setup requirements. Backups require tested restores. Runtime DB credentials must not own tables or bypass RLS.

## Security boundaries

Customer APIs require ownership checks; organization actions require membership, permission and station scope; platform-wide actions require explicit platform roles. Super Admin charger registration writes a salted Basic Auth password hash in the existing `charger_credentials` table, scoped through the registered device to its station and organization. The device-specific password is returned only when generated and is never read back. Gateways authenticate over WSS/TLS and recheck credential and commissioning state during a live connection. PostgreSQL leases fence multi-instance device ownership. QR content identifies a resource but does not authorize charging. Payment webhooks are verified before effects. Secrets and sensitive customer data are protected and redacted. See [SAFETY.md](SAFETY.md) for threat controls.

## Remaining implementation priority

1. Organizations, access, stations, vehicles, chargers, EVSEs, connectors and tariffs.
2. OCPP adapters with simulator/hardware validation, commands, sessions and meter evidence.
3. QR charging, reservations, live state and history.
4. Payments, wallet, reconciliation, tax and invoices.
5. Customer notifications, favorites, reviews, promotions and support.
6. Agreed external-network OCPI integration.
7. Performance, security, recovery and scaling changes justified by evidence.

## Decisions needing confirmation

Initial hardware and supported commands, first launch markets/payment providers, reservation fees and timing, wallet operating/legal model, local invoice/tax rules, external network agreements, SLA/traffic estimates and data-retention periods.
