# Customer Vehicle and Station Discovery API

**Status:** Implemented customer discovery, charging and reservation endpoints. Base path: `/api/v1`. All normal REST responses use `{ "success": true, "message": "Operation successful", "data": ... }`; errors use `{ "success": false, "message": "...", "data": null, "error": { "code": "..." } }` with the matching HTTP status. Paginated results add `meta: { page, limit, total, totalPages }`. Public fields use camelCase. Swagger is available at `/api/docs` when enabled.

`DELETE /users/me` requests account closure (202). A sole active OWNER of an active organization receives 409 `LAST_ORGANIZATION_OWNER`; assign another active, verified OWNER first. Active charging and outstanding invoice guards still apply. If ownership changes during the request, 409 `ACCOUNT_CLOSURE_OWNER_CHANGED` permits a safe retry.

## Vehicles (bearer JWT required)

| Method | Path | Action |
| --- | --- | --- |
| GET | `/vehicles` | List my active vehicles; `page`, `limit`, `sortBy=createdAt\|brand`, `sortOrder=asc\|desc` |
| POST | `/vehicles` | Add vehicle (201) |
| GET | `/vehicles/:id` | Get my active vehicle |
| PATCH | `/vehicles/:id` | Update my vehicle |
| DELETE | `/vehicles/:id` | Remove from active list (200, `data: null`) |
| PATCH | `/vehicles/:id/default` | Set or unset default via `{ "isDefault": true\|false }` |

Create requires `brand` and `model`; optional fields are `modelYear`, `registrationNumber`, `nickname`, `batteryCapacityKwh` (decimal string), `vehicleImageUrl` and `connectors: [{ connectorStandard, chargingType: "AC"|"DC" }]`. These connectors are user-declared preferences, not verified manufacturer specifications or a guarantee of compatibility. PATCH omits unchanged fields. Explicit `null` clears `modelYear`, `registrationNumber`, `nickname`, `batteryCapacityKwh` or `vehicleImageUrl`; `null` is invalid for `brand`, `model` and `connectors`. Send `connectors: []` to clear declarations. Updates replace connectors only when `connectors` is supplied. Removal marks a vehicle inactive so related history can remain. Cross-user or inactive lookups return `VEHICLE_NOT_FOUND` (404). Duplicate connector declarations return `INVALID_VEHICLE_CONNECTORS` (400). Only one active default vehicle can exist per user.

### Connector standards

`connectorStandard` in vehicle declarations and station filters, and `standard` in admin connector create and update, accept the 42 OCPI 2.3.0 connector types below. They describe the plug only and do not add charging protocol support. Case and whitespace are ignored. These older values are also accepted and saved as the standard identifier:

| Older value | Saved as |
| --- | --- |
| `Type 1`, `TYPE1` | `IEC_62196_T1` |
| `Type 2`, `TYPE2` | `IEC_62196_T2` |
| `CCS2` | `IEC_62196_T2_COMBO` |
| `NACS` | `SAE_J3400` |

`Bharat AC-001` and `Bharat DC-001` stay accepted as they are and match only themselves, because their plug mapping is not verified. Any other value returns 400. Two spellings of one standard with the same charging type are a duplicate declaration.

Responses to new writes return the standard identifier, so show the label to customers. Existing records are not rewritten and may still return an older value; matching, booking, charging Start and station filters treat it as the same standard.

| Identifier | Label |
| --- | --- |
| `CHADEMO` | CHAdeMO |
| `CHAOJI` | ChaoJi |
| `DOMESTIC_A` | Domestic A |
| `DOMESTIC_B` | Domestic B |
| `DOMESTIC_C` | Domestic C |
| `DOMESTIC_D` | Domestic D |
| `DOMESTIC_E` | Domestic E |
| `DOMESTIC_F` | Domestic F (Schuko) |
| `DOMESTIC_G` | Domestic G |
| `DOMESTIC_H` | Domestic H |
| `DOMESTIC_I` | Domestic I |
| `DOMESTIC_J` | Domestic J |
| `DOMESTIC_K` | Domestic K |
| `DOMESTIC_L` | Domestic L |
| `DOMESTIC_M` | Domestic M |
| `DOMESTIC_N` | Domestic N |
| `DOMESTIC_O` | Domestic O |
| `GBT_AC` | GB/T AC |
| `GBT_DC` | GB/T DC |
| `IEC_60309_2_single_16` | IEC 60309-2 single-phase 16 A |
| `IEC_60309_2_three_16` | IEC 60309-2 three-phase 16 A |
| `IEC_60309_2_three_32` | IEC 60309-2 three-phase 32 A |
| `IEC_60309_2_three_64` | IEC 60309-2 three-phase 64 A |
| `IEC_62196_T1` | Type 1 (SAE J1772) |
| `IEC_62196_T1_COMBO` | Combo Type 1 DC |
| `IEC_62196_T2` | Type 2 (Mennekes) |
| `IEC_62196_T2_COMBO` | CCS2 (Combo Type 2 DC) |
| `IEC_62196_T3A` | Type 3A |
| `IEC_62196_T3C` | Type 3C (Scame) |
| `MCS` | Megawatt Charging System (MCS) |
| `NEMA_5_20` | NEMA 5-20 |
| `NEMA_6_30` | NEMA 6-30 |
| `NEMA_6_50` | NEMA 6-50 |
| `NEMA_10_30` | NEMA 10-30 |
| `NEMA_10_50` | NEMA 10-50 |
| `NEMA_14_30` | NEMA 14-30 |
| `NEMA_14_50` | NEMA 14-50 |
| `PANTOGRAPH_BOTTOM_UP` | Pantograph bottom-up |
| `PANTOGRAPH_TOP_DOWN` | Pantograph top-down |
| `SAE_J3400` | NACS (SAE J3400) |
| `TESLA_R` | Tesla Roadster |
| `TESLA_S` | Tesla Model S |

## Public station discovery (no login required)

| Method | Path | Action |
| --- | --- | --- |
| GET | `/stations` | Search and page eligible public stations |
| GET | `/stations/nearby` | Geographic radius search, nearest first |
| GET | `/stations/:id` | Details, address, hours, media and amenities |
| GET | `/stations/:id/chargers` | Charger, EVSE and connector hierarchy |
| GET | `/stations/:id/evses` | Flattened EVSEs with recorded connectors |
| GET | `/stations/:id/connectors` | Flattened connectors with EVSE/device IDs |
| GET | `/stations/:id/availability` | Recorded availability summary |
| GET | `/stations/:id/tariffs` | Currently valid public tariff components |
| GET | `/tariffs/:id` | Currently applicable public tariff detail |
| GET | `/chargers/:id/status` | Recorded charger status with freshness |
| GET | `/stations/:id/compatibility` | Authenticated advisory match with `vehicleId` |

`/stations` supports `q` (station name or city), `countryCode` (two uppercase letters), `connectorStandard`, `minPowerKw`, `availability=AVAILABLE`, `sortBy=name|createdAt`, `sortOrder=asc|desc`, `page` and `limit`. `/stations/nearby` also requires `latitude` and `longitude`, with optional `radiusMeters` (100–50,000; default 10,000); it always sorts by geographic distance. Pagination defaults to page 1, limit 20, max limit 100. `distanceMeters` is a PostGIS geographic distance, not road distance. Example: `GET /api/v1/stations/nearby?latitude=28.6139&longitude=77.2090&radiusMeters=10000&page=1`.

Only public ACTIVE stations belonging to ACTIVE organizations with public listing enabled are visible. Private/ineligible IDs return `STATION_NOT_FOUND` (404). No organization settings, credentials or private tariff fields are serialized. Charger/connector state is `UNKNOWN` when the connection or heartbeat is stale, or accepted connector status was not received on the current connection, or conflicts with the EVSE state. Charger timestamps order physical events while server receipt establishes connection freshness. An active charging session is shown as charging, and a pending start is never advertised as available. An unchanged status on the same healthy connection remains evidence; Heartbeat alone does not prove availability. An active closure makes the availability summary `UNAVAILABLE`. No estimated price, driving time or battery state is fabricated. Pricing returns assignment scope and unit components as decimal strings, ISO currency and `priceKind: "UNIT_COMPONENTS"`, `estimate: false`; callers must interpret tariff restrictions and priority before a charge. Fixed/variable components carry `componentType`, `unit`, `stepSize`, `pricePerUnit`, effective `taxRate` and `taxInclusive`. Reservation slots and new booking responses retain `reservationFee` and add `taxRate`, `taxInclusive` and six-decimal `totalPayable`. The booking captures these values for the eventual reservation invoice; older bookings without a tax snapshot return null for the added fields.

## Favorites (bearer JWT required)

| Method | Path | Action |
| --- | --- | --- |
| GET | `/stations/favorites` | My visible favorites; `page`, `limit` |
| POST | `/stations/:id/favorite` | Idempotently add an eligible station (201) |
| DELETE | `/stations/:id/favorite` | Idempotently remove my favorite (200) |
| GET | `/users/me/favorites` | Same paginated favorite list |
| POST | `/users/me/favorites` | Add via `{ "stationId": "uuid" }` |
| DELETE | `/users/me/favorites/:stationId` | Remove my favorite |

Station detail includes `isFavorite: true|false` when a valid bearer token is supplied and `null` for anonymous calls. Invalid supplied tokens fail with 401. Favorites are user scoped by service checks and PostgreSQL RLS; favorites for stations that later become private/inactive are not listed. Add/remove responses contain `{ "stationId": "...", "isFavorite": true|false }`.

## Other customer endpoints

All paths below also use `/api/v1`. Bearer JWT is required except public station reviews, reservation capability, promotions and the provider webhook. `POST /payments/webhooks/razorpay` verifies `x-razorpay-signature` against the exact raw request body with the configured webhook secret; `x-razorpay-event-id` identifies the event for deduplication. It does not use Bearer authentication.

Charging start returns `UNPAID_CHARGING_LIMIT_REACHED` (409) when the customer's active sessions plus unpaid charging invoices across organizations reach the Super Admin's country/currency setting. The default limit is 2. An idempotent replay of an existing start still returns its original command. Remote Stop must be verified before a start. A Stop request may be retried with a new key after 30 seconds if the previous command is no longer pending or sending and no physical end was recorded; a repeated key returns its original command.

| Method | Path | Current behavior |
| --- | --- | --- |
| POST | `/charging/qr/resolve` | `{ "code": "..." }` resolves an active QR to station, EVSE, connector and eligible customer reservation; `canStart` and `reasonCode` reflect current hardware, policy and tariff eligibility, without dispatching a command |
| POST | `/charging/sessions/start` | `{ "connectorId": "uuid", "vehicleId"?: "uuid", "idempotencyKey": "..." }` returns `{ "sessionId", "commandId", "status": "START_REQUESTED" }`; physical charging begins only after correlated charger evidence |
| POST | `/charging/sessions/:id/cancel-pending-start` | For an owned `START_REQUESTED` session only. Returns `CANCELLED` if all remote-start attempts are proven unsent or explicitly rejected; otherwise `CANCELLATION_PENDING` until charger-side no-transaction evidence is verified. This is distinct from Remote Stop. |
| POST | `/charging/sessions/:id/stop` | `{ "idempotencyKey": "..." }` returns `{ "sessionId", "commandId", "status": "STOP_REQUESTED" }` for an owned active physical session; charger acknowledgement alone does not complete it |
| GET | `/charging/sessions` | Paginated owned session history, including `pendingStartDeadline` and `cancellationStatus` |
| GET | `/charging/sessions/:id` | Owned persisted physical state, including `pendingStartDeadline`, `cancellationStatus` and the same live `metrics` object returned by the live stream |
| GET | `/charging/sessions/:id/meter-values` | Paginated persisted meter evidence |
| GET | `/charging/sessions/:id/events` | Paginated owned lifecycle events; raw event payload is withheld |
| GET | `/charging/sessions/:id/live` | Bearer-authenticated SSE snapshots from persisted session and latest meter evidence; polls every two seconds and closes at a terminal state or after one minute. The existing `session` and `latestMeter` objects remain. A new `metrics` object reports `consumedEnergyKwh`, `elapsedDurationSeconds`, `estimatedCost`, immutable `tariff` (ID, source and unit components), `currency`, `meterTimestamp` (the timestamp of the latest cumulative energy register used for energy and cost), verified `powerKw`, `voltageV`, `currentA`, `electricalTelemetryTimestamp`, and `supportedTelemetry`. Unknown values are `null`; the telemetry list contains only persisted evidence types. The cost is an estimate from the captured tariff, never a payment or final invoice. |
| GET | `/charging/sessions/:id/summary` | Physical summary and separate payment status; settlement is `null` until proven |
| GET | `/stations/:id/reservation-slots` | `?date=YYYY-MM-DD` returns `reservable`, `reasonCode` and eligible slots with fee/currency and provisional physical-end flags; disabled policy returns `RESERVATIONS_DISABLED`, insufficient hardware evidence returns `HARDWARE_RESERVATION_UNAVAILABLE` |
| POST | `/reservations` | `{ "evseId": "uuid", "startsAt": "ISO datetime with Z or UTC offset", "endsAt": "ISO datetime with Z or UTC offset", "vehicleId"?: "uuid", "idempotencyKey": "..." }` creates a `PENDING` booking; charger ReserveNow acceptance is required for confirmation. Send the selected slot's original UTC timestamps without converting them again. |
| GET | `/reservations`, `/reservations/:id` | Paginated owned reservations and detail |
| GET | `/reservations/notifications`, `/reservations/:id/events` | Owned booking notices and status history |
| POST | `/reservations/:id/cancel` | Cancels an unsent pending booking or returns `CANCEL_REQUESTED` for a confirmed booking; hardware cancellation and fee effects follow the existing policy |

A pending booking expires without an invoice if ReserveNow was not accepted by
start plus its saved grace period. A late acceptance releases the charger hold
through CancelReservation and never issues a fee invoice. A confirmed no-show
keeps its configured fee only when charger, connector, controller and station
availability during the grace window is proven by stored evidence. Disconnection,
faults or missing evidence waive the full fee; the reservation event records why.
An unresolved customer cancellation keeps a confirmed booking from being finalized
as a no-show while its command can still complete. Once the command expires,
an uncertain or unsent outcome waives the fee and retains the command evidence
for review; an accepted cancellation uses the first request time for its fee.
If the charger explicitly rejects cancellation, a first customer request at or
before the reservation's snapped cutoff still waives the full no-show fee.
Unpaid amounts receive a credit note; collected refundable amounts return to
the in-app wallet. Late or locally rejected requests follow the existing policy.
| GET | `/wallet`, `/wallet/transactions`, `/wallet/transactions/:id` | Owned balances and recorded transaction history; amounts are decimal strings |
| GET | `/payment-methods`, `/payments/history`, `/payments/:id` | Masked methods, owned attempts, receipts, refunds and payment intent status; reads do not capture or credit funds |
| GET | `/payments/providers` | Available provider and public Checkout key; secret credentials are never returned |
| POST | `/payments/intents` | Create or resume an owned wallet top-up or outstanding-invoice Checkout order |
| POST | `/payments/confirm` | Verify Checkout result, or recover using only the internal initiation `paymentId` |
| POST | `/payments/webhooks/razorpay` | Provider-only signed raw-body webhook; durably stores verified events before acknowledgement |
| POST | `/invoices/:id/settle` | Settle an owned payable invoice from available wallet balance |
| GET | `/invoices`, `/invoices/:id` | Owned recorded invoices, line items, applied settlements and outstanding amount |
| GET | `/invoices/:id/download` | Render an owned issued invoice as a PDF; 404 for an unowned or missing invoice; archival storage remains deferred |
| GET | `/stations/:id/reviews` | Published reviews for an eligible public station |
| POST | `/stations/:id/reviews` | Owned completed-session review, initially `PENDING` moderation |
| PATCH, DELETE | `/reviews/:id` | Edit/resubmit or remove own review; PATCH preserves omitted fields, accepts `reviewText: null` to clear text, and rejects `rating: null` |
| POST, GET | `/support/tickets` | Create and list owned support tickets |
| GET | `/support/tickets/:id` | Own ticket and non-internal messages |
| POST | `/support/tickets/:id/messages` | Reply to own open ticket |
| GET | `/promotions` | Currently public, active offers only |
| POST | `/coupons/validate` | Check a supplied public coupon and current global/per-user redemption limits; no redemption or final discount quote |

Example: `GET /api/v1/wallet` returns `{"success":true,"message":"Operation successful","data":{"wallets":[{"id":"uuid","currency":"INR","balance":"0","status":"ACTIVE"}]}}`. When all three Razorpay credentials are absent, `POST /api/v1/payments/intents` returns HTTP 503 with code `PAYMENT_PROVIDER_UNAVAILABLE`.

### Customer payments

For the Next.js PWA, the primary flow is `GET /invoices` or `GET /invoices/:id` to show the exact outstanding decimal amount, `GET /wallet` to check available funds, a wallet top-up if needed, then `POST /invoices/:id/settle` with `{ "idempotencyKey":"stable-settlement-key" }`. The settlement response is `{ invoiceId, settlementId, status }`. The server debits the exact six-decimal outstanding amount; the browser must not round it. For example, an invoice due of ₹2.123456 can be covered by a ₹3.00 top-up, followed by an exact ₹2.123456 wallet debit. An invoice below ₹1 is settled the same way after a top-up of at least ₹1.

For a preset or custom top-up, send `POST /payments/intents` with `{ "purpose":"WALLET_TOPUP", "amount":"500.00", "currency":"INR", "idempotencyKey":"stable-client-key" }`. Direct gateway payment is also available for an owned outstanding invoice with `{ "purpose":"INVOICE", "invoiceId":"uuid", "idempotencyKey":"stable-client-key" }` when its exact due amount is whole paise and at least ₹1. A fractional-paise or smaller invoice returns `PAYMENT_AMOUNT_UNSUPPORTED` (409); use wallet top-up and settlement. The gateway may impose an account-specific maximum, so show its error and let the customer use supported top-ups. The server computes invoice due and never rounds it. The response data is `{ paymentIntentId, paymentId, provider, checkout: { key, order_id, amount, currency }, status }`; `checkout.amount` is integer paise and `key` is public. Load the official Razorpay web Standard Checkout in the PWA using these values. Enabled UPI, card, net banking and external wallet methods are managed by the provider.

Persist the idempotency key and internal `paymentId` before opening Checkout. After Checkout, send `POST /payments/confirm` with `{ paymentId, orderId, providerPaymentId, signature }`, using the provider's returned order ID, payment ID and signature. After a page reload, closed tab or missed callback, send `{ paymentId }` to the same POST route to reconcile server-owned order attempts. This may capture and credit funds; `GET /payments/:id` only reads recorded state. The payment detail includes `paymentIntentStatus`, `attempts[]`, `receipt` and `refunds[]`; `GET /payments/history` paginates recorded attempts. Read `GET /wallet` or `GET /invoices/:id` for the resulting balance or invoice status before allowing another payment. Wallet settlement checks provider orders, including receipt recovery when no local order ID was saved, and their payments first. It proceeds when no payment is captured, authorized or in progress; a later provider capture is recorded for reconciliation without a second invoice settlement. A local `FAILED` intent does not cancel a provider order. Show `RECONCILIATION_REQUIRED` as pending operator resolution, not as a paid invoice.

If provider status cannot be verified temporarily, confirmation or order recovery returns `PAYMENT_PROVIDER_UNAVAILABLE` (503). Keep the original `paymentId` and idempotency key and retry status recovery; do not start an unrelated payment attempt while capture is uncertain. If an invoice becomes void or its currency or exact outstanding amount changes, an old Checkout order is not reusable and a captured payment requires reconciliation. A fully credited invoice cannot create a zero-value wallet debit; settlement returns `INVOICE_PAID` (409).

For a reservation cancellation or fee-waived no-show, a policy credit note reduces the unpaid receivable. Any collected refundable portion is credited exactly once to the customer's in-app wallet and appears in wallet transaction history. The original invoice total and tax snapshot remain unchanged.

Each country deployment runs one active payment provider with its own database. Keep test and live records in separate databases when changing mode; do not switch credentials or providers while old payment intents remain open. The India deployment uses Razorpay and INR. The existing Razorpay Checkout request and response fields above are unchanged. Payment amounts in Checkout are provider minor units, while wallet and invoice balances retain six-decimal precision.

Verified but unprocessed provider events are retried up to six times with a 30-second interval; exhausted events remain `NEEDS_REVIEW` in the existing webhook event table for operator reconciliation. Funded refunds cannot be posted without an accounting reversal under the existing financial guards.

Charging start/stop and reservation creation require the persistent OCPP command worker to be enabled; otherwise start/stop return `CHARGING_INTEGRATION_UNAVAILABLE` (503) and booking creation returns `RESERVATION_INTEGRATION_UNAVAILABLE` (503). A connected commissioned charger, current hardware evidence, verified capabilities and applicable organization/reservation policy are still required. Ineligible starts can return `CONNECTOR_UNAVAILABLE`, `RESERVATION_REQUIRED` or `EVSE_BUSY` (409); an unowned stop returns `CHARGING_SESSION_NOT_FOUND` (404), and a non-active stop returns `CHARGING_NOT_ACTIVE` (409). An unavailable booking slot returns `RESERVATION_SLOT_UNAVAILABLE` (409). Commands, meter evidence and deferred invoices remain separate from payment capture. The `is_public` coupon flag defaults to false; an operator must explicitly publish an offer before public listing.

## Verification

Run `npx prisma validate`, `npm run typecheck`, `npm run lint`, `npm run build`, `npm run test:auth`, `npm run test:charging`, `npm run test:ocpp-schema`, `npm run test:ocpp-adapters` and `npm run test:coverage`. The CI workflow migrates disposable PostGIS databases and runs customer/Admin HTTP, RLS, financial and OCPP WebSocket fixtures. Each script must only target its isolated disposable database. Platform Super Admin oversight is documented in [Admin API](ADMIN-API.md); Organization/CPO APIs are documented in [Organization API](ORGANIZATION-API.md). OCPI remains future work.

Customer mobile authentication uses `POST /api/v1/auth/otp/request` and `/verify` with `channel: "SMS"` when TextBee is configured. A verified SMS or Email OTP can register a customer without `firstName`; profile completion is optional through `PATCH /api/v1/users/me`. Existing email/Google customers can add a verified mobile number using protected `/api/v1/auth/phone/link/request` and `/verify`; see [Auth contract](AUTH-CONTRACT.md).
