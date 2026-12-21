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
| Invoices and revenue report | Yes | No | No |

OWNER and MANAGER require `ALL_STATIONS`. OPERATOR requires
`ASSIGNED_STATIONS`. The exact 12 permission keys are defined in
`src/database/organization-permissions.ts` and inserted by migration
`20261221020000_organization_read_access`. The audited Super Admin route
`POST /api/v1/admin/organizations/:id/owner` assigns the first owner to an
existing ACTIVE user with a verified email or phone. It does not grant a
platform role. The first owner action is rejected if an active owner exists.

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

List routes use `page` and `limit` (maximum 100). Report filters `from` and
`to` must be supplied together as an ISO time range of at most 366
days where time filtering applies. Omitting both returns the approved all-time report.
Every query filters on the route organization; station resources also filter
on assigned stations. Cross-organization access returns 403. An inaccessible
resource ID returns 404. Charger credentials, raw QR payloads, payment provider
IDs and customer contact details are omitted. Finance is organization-wide
and is available only to OWNER.

Revenue reports group by currency. `invoiced` is the sum of issued invoice
grand totals, `collected` is applied customer invoice settlements, `credited`
is issued credit notes, and `outstanding` is invoiced minus collected minus
credited. These are customer invoice accounting figures, not CPO payouts.
Negative outstanding remains visible if existing accounting data is inconsistent;
this read API does not alter billing records.

The migration adds SELECT-only policies for operating hours, station closures,
tariff elements/components, settlements, credit notes and the matching
country/currency platform settings row. No organization write policy is added.
The application still applies explicit organization and station filters because
PostgreSQL combines permissive SELECT policies.

Phase 2 management routes are deferred until Phase 1 review. Platform
activation, charger credentials and commissioning remain Super Admin actions.
