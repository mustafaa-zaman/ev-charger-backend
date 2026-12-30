# Organization API, Phase 1

Phase 1 uses the existing customer bearer token. `GET /api/v1/users/me` continues to
list active organization roles. There is no separate CPO login. Organization reads
require an ACTIVE user, ACTIVE organization and ACTIVE membership. The request's
permission and station assignments are checked and row-locked in the same
transaction as the read. Suspended organizations have no CPO API access.

## Roles

| Read permission | OWNER | MANAGER | OPERATOR |
| --- | --- | --- | --- |
| Profile, dashboard, stations, chargers, tariffs, reservations, sessions, operations reports | Yes | Yes | Assigned stations only |
| Billing settings and staff | Yes | Yes | No |
| Invoices, revenue report and organization finance | Yes | No | No |

OWNER and MANAGER require `ALL_STATIONS`. OPERATOR requires
`ASSIGNED_STATIONS`. The exact 12 permission keys are defined in
`src/database/organization-permissions.ts` and inserted by migration
`20261221020000_organization_read_access`. The audited Super Admin route
`POST /api/v1/admin/organizations/:id/owner` assigns the first owner to an
existing ACTIVE user with a verified email or phone. It does not grant a
platform role. The first owner action is rejected if an active owner exists.

OWNER and MANAGER may use these `POST /api/v1/organizations/:organizationId`
staff controls with `org.stations.manage` for their own organization. OPERATOR
cannot mutate them. Each requires a nonblank `reason` (3–500 characters),
records the actor in the audit log, and uses the normal response envelope:

| Route | Body | Data on success (201) |
| --- | --- | --- |
| `/charging/sessions/:sessionId/stop` | `{idempotencyKey,reason}` | `{sessionId,commandId,status:"STOP_REQUESTED"}` |
| `/charging/sessions/:sessionId/force-close` | `{reason}` | `{sessionId,status:"FAILED",failureCode:"OPERATOR_FORCE_CLOSED"}` |
| `/reservations/:reservationId/cancel` | `{reason}` | `{reservationId,status:"CANCELLED",commandId?}` |

Remote Stop follows the customer retry and physical-evidence rules. Force-close
requires disconnection or fresh Available evidence on the current connection;
it leaves meter and invoice fields untouched. Reservation cancellation revokes
the booking token, queues CancelReservation when needed on an online charger,
and waives the fee. Offline cancellation updates the booking immediately;
any later ReserveNow acceptance cannot reconfirm or invoice it. Refundable
collected fees are credited once to the customer's wallet.

## Read routes

All routes below are `GET /api/v1/organizations/:organizationId/...`.

- `/`, `/billing-settings`, `/dashboard`
- `/members`, `/roles`
- `/stations`, `/stations/:stationId`
- `/chargers`, `/chargers/:chargerId/status`
- `/tariffs`, `/tariffs/:tariffId`, `/tariff-assignments`
- `/reservations`, `/reservations/:reservationId`
- `/charging/sessions`, `/charging/sessions/:sessionId`
- `/invoices`, `/invoices/:invoiceId`
- `/reports/charging`, `/reports/stations`, `/reports/revenue`
- `/finance/summary`, `/finance/entries`, `/finance/stations`
- `/finance/statements`, `/finance/statements/:statementId`,
  `/finance/statements/:statementId/export` (CSV)

List routes use `page` and `limit` (maximum 100). Report filters `from` and
`to` must be supplied together as an ISO time range of at most 366
days where time filtering applies. Omitting both returns the approved all-time report.
Report `from` and `to` filters require absolute datetimes with `Z` or an explicit UTC offset. Tariff assignment `validFrom` and `validTo` use the same rule; update still accepts `null` to clear a boundary. Returned absolute instants are UTC. Calendar dates and local operating hours keep their existing formats.
Every query filters on the route organization; station resources also filter
on assigned stations. Cross-organization access returns 403. An inaccessible
resource ID returns 404. Charger credentials, raw QR payloads, payment provider
IDs and customer contact details are omitted. Finance is organization-wide
and is available only to OWNER.

Revenue reports group by currency. `invoiced` is the sum of issued invoice
grand totals, `collected` is applied customer invoice settlements, `credited`
is issued credit notes, and `outstanding` is invoiced minus collected minus
credited. These are customer invoice accounting figures, not CPO payouts;
earnings, commission, statements and payouts are under `/finance` and described in
[organization finance](ORGANIZATION-FINANCE.md).
Negative outstanding remains visible if existing accounting data is inconsistent;
this read API does not alter billing records.

The migration adds SELECT-only policies for operating hours, station closures,
tariff elements/components, settlements, credit notes and the matching
country/currency platform settings row. No organization write policy is added.
The application still applies explicit organization and station filters because
PostgreSQL combines permissive SELECT policies.

## Phase 2 management

All routes below use the existing customer bearer token and prefix
`/api/v1/organizations/:organizationId`. Bodies are validated with an allowlist;
unknown fields return 400. Organization or station IDs from a different tenant
are rejected. Writes and their audit rows commit together. An OWNER can manage
profile, staff, billing, stations, tariffs, reservation policies and support.
A MANAGER can manage stations, tariffs, reservation policies and support.
OPERATOR retains assigned-station reads only. Invoices and finance remain OWNER-only.

| Method and path | Body or query | Result |
| --- | --- | --- |
| `PATCH /` | Optional `name`, `supportEmail`, `supportPhoneE164`, HTTPS `logoUrl`, `brandColor` | Updated public organization profile |
| `POST /members` | `userId`, `role`, optional `stationIds` for OPERATOR | Membership and station scope |
| `PATCH /members/:memberId` | Optional `role`, `status`, `stationIds` | Updated membership; last active OWNER cannot be removed |
| `PUT /members/:memberId/stations` | `stationIds` | Replaced OPERATOR assignments |
| `POST /stations` | Admin station-create fields except organization and country | Own-organization DRAFT station |
| `PATCH /stations/:stationId` | Admin station-update fields | Updated own station |
| `POST /stations/:stationId/hours` | `dayOfWeek`, `opensAt`, `closesAt`, `isClosed` | Weekly hours row |
| `POST /stations/:stationId/closures` | `startsAt`, `endsAt`, optional `reason` | PENDING, CONFIRMED or ACTIVE booking overlap is rejected |
| `GET /stations/:stationId/closures` | `page` (default 1), `limit` (default 20, max 100) | Closure metadata in `data` and pagination `meta`, ordered by start descending then ID ascending |
| `PATCH /stations/:stationId/closures/:closureId` | Optional `startsAt`, `endsAt`, `reason`; at least one required | Future closure updated; active closure may change reason or end later than now, but its start is fixed |
| `DELETE /stations/:stationId/closures/:closureId` | None | Future: `{id,stationId,deleted:true}`; active: row retained and `{id,stationId,ended:true}` |
| `POST /tariffs` | `name`, `pricePerKwh` | ENERGY tariff in organization currency |
| `PATCH /tariffs/:tariffId` | Optional `name`, `pricePerKwh` | New successor tariff for rate changes; old tariff remains historical |
| `PATCH /tariffs/:tariffId/status` | `status`: ACTIVE or INACTIVE | Tariff status |
| `POST /tariff-assignments` | `stationId`, `tariffId`, optional EVSE/connector, priority and dates | Assignment |
| `PATCH /tariff-assignments/:assignmentId` | Optional priority and dates | Updated assignment |
| `DELETE /tariff-assignments/:assignmentId` | None | `{id, removed:true}` |
| `GET/PATCH /reservation-policy` | Full existing reservation-policy DTO on PATCH | Organization default policy or inherited marker |
| `GET/PATCH /stations/:stationId/reservation-policy` | Full existing reservation-policy DTO on PATCH | Effective station policy and source |
| `PATCH /billing-settings` | Existing billing fields except `deferredBillingEnabled` | Effective settings and inheritance sources |
| `GET /support/tickets` | `page`, `limit` | Paginated organization tickets without customer contact fields |
| `GET /support/tickets/:ticketId` | None | Ticket and customer-visible messages only |
| `PATCH /support/tickets/:ticketId` | `status` | Existing allowed support state transition |
| `POST /support/tickets/:ticketId/messages` | `message` | Customer-visible reply |

### Write payloads and responses

The normal API envelope wraps results in `data`. List results also include
`meta` with `page`, `limit`, `total` and `totalPages`. New write routes return
the IDs and fields shown above; they do not return database models or customer
contact records. UUID path parameters are validated before service execution.

- Profile fields are optional. `name` is 2–200 characters; `supportEmail` must
  be an email address, `supportPhoneE164` must be E.164, `logoUrl` must be HTTPS,
  and `brandColor` must be a hex color. Explicit `null` is invalid; unspecified
  fields are retained.
  `GET /` also returns `brandColor` when configured.
- `POST /members` requires an existing `userId` UUID and `role` of OWNER,
  MANAGER or OPERATOR. OPERATOR may include `stationIds` UUIDs from this
  organization. `PATCH /members/:memberId` accepts optional `role`, `status`
  (`ACTIVE`, `SUSPENDED`, `REVOKED`) and `stationIds`; role and assignments change
  atomically. `PUT /members/:memberId/stations` requires a `stationIds` array
  and only applies to an active OPERATOR. A revoked membership is terminal.
- Station creation requires `name`, `slug`, `addressLine1`, `city`, `latitude`,
  `longitude`, IANA `timezone`, `isPublic` and `openingType` (`24_HOURS` or
  `SCHEDULED`). The server supplies organization and country. Station updates
  accept only `name`, `addressLine1`, `city`, `latitude`, `longitude`, `isPublic`
  and `openingType`. Neither route accepts station status or charger fields.
  Hours use ISO `dayOfWeek` 1–7 and `HH:mm` opening/closing times. Closures use
  ISO timestamps; repeating an identical closure returns its existing ID.
- Tariff creation requires `name` and `pricePerKwh` as a positive decimal with
  at most six fractional digits. The server supplies organization currency.
  Updates accept `name` and/or `pricePerKwh`; a rate change returns the
  successor ID and `previousTariffId`. Assignments require own `stationId`
  and `tariffId`, with optional own `evseId`, `connectorId`, `priority`,
  `validFrom` and `validTo`. Assignment updates accept priority and dates.
- Reservation policy writes use the existing contract: `enabled`, `feeMode`
  (`FREE` or `PAID`), `reservationFee`, organization `currency`, `slotMinutes`,
  `maxDurationMinutes`, `maxAdvanceDays`, `cancellationCutoffMinutes`,
  `gracePeriodMinutes`, `noShowBehavior`, `lateCancellationFee`, `noShowFee`,
  and optional `reservationRequired`. Monetary fields are decimal strings with
  at most six fractional digits. `maxAdvanceDays` is 1–365. Policy responses add effective `taxRate`,
  `taxInclusive` and `totalPayable`. GET responses include `source` and `policy`;
  an absent organization override returns `source: INHERITED` and `policy: null`.
  An enabled policy cannot require booking while the effective organization
  setting disables booking (400 `INVALID_RESERVATION_SETTINGS`). A disabled
  station policy remains a valid station-level override.
- Billing PATCH permits only `defaultTariffId`, `chargingRatePerKwh`,
  `reservationEnabled`, `reservationRequired`, `reservationFee`,
  `cancellationFee`, `taxRate` and `taxInclusive`. A nullable field can clear
  the organization override and restore platform inheritance. The response
  includes the effective values and their existing source fields.
  Requiring booking while organization booking is disabled, or disabling
  booking while an effective station policy still requires it, returns 400
  and rolls back the change. Station policies retain their existing precedence.
- Support list accepts `page` and `limit` (maximum 100). Status PATCH accepts
  `OPEN`, `IN_PROGRESS`, `RESOLVED` or `CLOSED` according to the existing
  transition rules. Replies require a nonblank message of 1–2000 characters.
  The ticket detail returns customer-visible messages without sender user IDs.

Malformed or unknown fields return 400. Unauthorized roles, suspended
organizations and revoked membership return 403; suspended user sessions fail
authentication with 401. A foreign or inaccessible resource returns 404.
Duplicate membership, a last-owner removal, invalid state transitions and
confirmed booking conflicts return 409. The server applies the same response
envelope and versioning as the Phase 1 routes.

Existing-user membership requires the user's UUID obtained from an existing
verified account through a trusted offline handoff. The CPO API does not expose
a global customer directory or an invitation workflow. Duplicate membership
returns 409; a revoked membership cannot be edited. For OPERATOR, role changes
and station assignments are atomic. A suspended user is rejected by authentication;
suspended organizations and revoked memberships fail organization authorization.

`deferredBillingEnabled`, organization legal identity, verification, activation,
charger provisioning and credentials, commissioning, capabilities, QR credential
operations and platform settings remain Super Admin-only. The CPO station-create
route creates DRAFT stations; Super Admin activation remains required. Customer
charging, reservation execution and invoice generation contracts are unchanged.

## Station management detail

`GET /api/v1/organizations/:organizationId/stations/:stationId` retains its existing fields and adds `organizationId`, `latitude`, `longitude`, IDs for operating hours, closure timestamps, and nested charger/EVSE/connector summaries. Each hour keeps legacy `day_of_week`, `opens_at`, `closes_at`, `is_closed`, `valid_from`, `valid_until` with their existing wire values; normalized `dayOfWeek`, `opensAt`, `closesAt`, `isClosed`, `validFrom`, `validUntil` use nullable local `HH:mm:ss` times and nullable `YYYY-MM-DD` calendar dates. Each closure keeps legacy `starts_at`, `ends_at`, `created_at`, `updated_at` alongside the same ISO instants under camelCase keys. The snake_case fields are deprecated but remain in the response. Charger and connector availability is adjusted for stale heartbeat/status evidence. The closure list and mutation routes above require `org.stations.manage` (OWNER or MANAGER, own organization). OPERATOR remains read-only and cannot use these routes. Foreign station and closure IDs return 404; invalid UUID/ISO timestamps, absolute timestamps lacking `Z` or an explicit UTC offset, or empty PATCH bodies return 400. A POST or changed PATCH interval conflicting with PENDING, CONFIRMED or ACTIVE reservations, or an attempt to alter/delete an ended closure, returns 409. Active closures may be shortened or ended immediately; closure writes and reservation booking serialize on a station transaction lock. No reservation is cancelled automatically. List and detail responses never expose QR secrets.
