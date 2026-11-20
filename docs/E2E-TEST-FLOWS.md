# E2E flow status

## Customer

`scripts/verify-auth-http.ts` verifies OTP login, Google token handling, refresh/session behavior, profile updates, and logout against Nest and a disposable database. `scripts/verify-customer-http.ts` verifies selected vehicle, station, favorite, charging history/SSE, wallet/payment/invoice read, review, support, promotion, admin, and ownership paths with synthetic fixtures. These are connected HTTP/database checks, not the complete requested customer journey.

**BLOCKED:** physical charging start/stop, OCPP transaction confirmation and final meter evidence, cost calculation, new invoice issuance, and PDF download. Customer start/stop is intentionally unavailable; OCPP adapters do not yet complete transaction workflows. Tax/rounding rules and an invoice document storage integration are not approved/configured. No test fabricates these steps.

## Reservations

The database test verifies overlapping confirmed reservations are rejected. Customer HTTP tests verify capability responses and recorded reservation reads. **BLOCKED:** booking, charger confirmed reservation, cancellation, expiry and no-show journey; hardware capability/confirmation workflow is not implemented.

## Super Admin

The customer HTTP suite uses an explicitly assigned platform role to verify dashboard aggregates, oversight reads, status changes, audit evidence, and non-admin denial. The route gate covers all 30 registered admin routes for customer denial. Additional stateful, concurrent and cross-tenant admin journeys remain **BLOCKED** pending route-specific tests.
