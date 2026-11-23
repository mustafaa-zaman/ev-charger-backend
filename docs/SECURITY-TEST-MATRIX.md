# Route Security Test Matrix

Generated from the actual NestJS OpenAPI document by `scripts/verify-customer-http.ts`.
PASS records only an assertion executed by the cited verification script.
The ownership and negative-input entries include database side-effect snapshots.
Other route-specific and concurrency coverage remains unproven;
BLOCKED means the full security gate is incomplete.

Routes: 125; anonymous denials: 105; admin role denials: 52.

| Method | Route | Auth | Role | Anonymous test | Role test | Ownership | Negative input | Test reference | Full gate |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| GET | `/api/v1/health/live` | Public | — | — | — | — | — | — | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/health/ready` | Public | — | — | — | — | — | — | BLOCKED: route-specific security cases incomplete |
| POST | `/api/v1/auth/otp/request` | Public | — | — | — | — | — | — | BLOCKED: route-specific security cases incomplete |
| POST | `/api/v1/auth/otp/verify` | Public | — | — | — | — | — | — | BLOCKED: route-specific security cases incomplete |
| POST | `/api/v1/auth/social/nonce` | Public | — | — | — | — | — | — | BLOCKED: route-specific security cases incomplete |
| POST | `/api/v1/auth/social` | Public | — | — | — | — | — | — | BLOCKED: route-specific security cases incomplete |
| POST | `/api/v1/auth/social/link` | JWT | Authenticated | PASS: 401 | — | Not assessed here | — | — | BLOCKED: route-specific security cases incomplete |
| POST | `/api/v1/auth/refresh` | Public | — | — | — | — | — | — | BLOCKED: route-specific security cases incomplete |
| POST | `/api/v1/auth/logout` | JWT | Authenticated | PASS: 401 | — | Not assessed here | — | — | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/users/me` | JWT | Authenticated | PASS: 401 | — | Not assessed here | — | — | BLOCKED: route-specific security cases incomplete |
| PATCH | `/api/v1/users/me` | JWT | Authenticated | PASS: 401 | — | Not assessed here | — | — | BLOCKED: route-specific security cases incomplete |
| DELETE | `/api/v1/users/me` | JWT | Authenticated | PASS: 401 | — | Not assessed here | — | — | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/users/me/sessions` | JWT | Authenticated | PASS: 401 | — | Not assessed here | — | — | BLOCKED: route-specific security cases incomplete |
| DELETE | `/api/v1/users/me/sessions/{id}` | JWT | Authenticated | PASS: 401 | — | Not assessed here | — | — | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/vehicles` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B vehicle list excludes Customer A vehicle | — | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| POST | `/api/v1/vehicles` | JWT | Authenticated | PASS: 401 | — | Not assessed here | PASS: Vehicle creation rejects userId mass assignment | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/vehicles/{id}` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B cannot read Customer A vehicle | — | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| PATCH | `/api/v1/vehicles/{id}` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B cannot edit Customer A vehicle | PASS: Vehicle update rejects userId mass assignment | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| DELETE | `/api/v1/vehicles/{id}` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B cannot delete Customer A vehicle | — | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| PATCH | `/api/v1/vehicles/{id}/default` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B cannot select Customer A vehicle as default | — | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/stations/nearby` | Public | — | — | — | — | — | — | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/stations/favorites` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B legacy favorites exclude Customer A favorite | — | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/stations` | Public | — | — | — | — | PASS: SQL-like input remains a literal search | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/stations/{id}` | Public | — | — | — | — | PASS: Private, suspended and unlisted stations stay hidden | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/stations/{id}/chargers` | Public | — | — | — | — | PASS: Private, suspended and unlisted stations stay hidden | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/stations/{id}/connectors` | Public | — | — | — | — | PASS: Private, suspended and unlisted stations stay hidden | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/stations/{id}/evses` | Public | — | — | — | — | PASS: Private, suspended and unlisted stations stay hidden | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/stations/{id}/compatibility` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B cannot use Customer A vehicle for compatibility | — | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/stations/{id}/availability` | Public | — | — | — | — | PASS: Private, suspended and unlisted stations stay hidden | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/stations/{id}/tariffs` | Public | — | — | — | — | PASS: Private, suspended and unlisted stations stay hidden | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| POST | `/api/v1/stations/{id}/favorite` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B favorite creation does not change Customer A favorite | — | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| DELETE | `/api/v1/stations/{id}/favorite` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B favorite deletion leaves Customer A favorite untouched | — | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/tariffs/{id}` | Public | — | — | — | — | — | — | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/chargers/{id}/status` | Public | — | — | — | — | PASS: Private-station charger status is hidden | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/users/me/favorites` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B favorites exclude Customer A favorite | — | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| POST | `/api/v1/users/me/favorites` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B favorite creation remains separately owned | — | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| DELETE | `/api/v1/users/me/favorites/{stationId}` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B favorite deletion does not remove Customer A favorite | — | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/wallet` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B wallet excludes Customer A wallet | — | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/wallet/transactions` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B ledger view excludes Customer A movement | — | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/wallet/transactions/{id}` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B cannot read Customer A wallet movement | — | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/payment-methods` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B methods exclude Customer A method | — | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| POST | `/api/v1/payments/intents` | JWT | Authenticated | PASS: 401 | — | Not assessed here | PASS: 30 seeded invalid amount strings leave finance unchanged | scripts/verify-customer-http.ts | BLOCKED: verified provider adapter unavailable |
| GET | `/api/v1/payments/history` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B payments exclude Customer A attempt | — | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/payments/{id}` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B cannot read Customer A payment attempt | — | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/invoices` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B invoices exclude Customer A invoice | — | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/invoices/{id}/download` | JWT | Authenticated | PASS: 401 | — | Not assessed here | — | — | BLOCKED: stored PDF and storage integration unavailable |
| GET | `/api/v1/invoices/{id}` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B cannot read Customer A invoice | — | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/stations/{stationId}/reviews` | Public | — | — | — | — | — | — | BLOCKED: route-specific security cases incomplete |
| POST | `/api/v1/stations/{stationId}/reviews` | JWT | Authenticated | PASS: 401 | — | Not assessed here | PASS: Rating below allowed range is rejected | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| PATCH | `/api/v1/reviews/{id}` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B cannot edit Customer A review | — | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| DELETE | `/api/v1/reviews/{id}` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B cannot delete Customer A review | — | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/support/tickets` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B tickets exclude Customer A ticket | — | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| POST | `/api/v1/support/tickets` | JWT | Authenticated | PASS: 401 | — | Not assessed here | PASS: Customer B cannot link Customer A charging session | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/support/tickets/{id}` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B cannot read Customer A support ticket | — | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| POST | `/api/v1/support/tickets/{id}/messages` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B cannot append to Customer A ticket | — | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/promotions` | Public | — | — | — | — | — | — | BLOCKED: route-specific security cases incomplete |
| POST | `/api/v1/coupons/validate` | JWT | Authenticated | PASS: 401 | — | Not assessed here | — | — | BLOCKED: route-specific security cases incomplete |
| POST | `/api/v1/charging/qr/resolve` | JWT | Authenticated | PASS: 401 | — | Not assessed here | — | — | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/charging/sessions` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B sessions exclude Customer A session | — | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/charging/sessions/{id}/meter-values` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B cannot read Customer A meter evidence | — | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/charging/sessions/{id}/events` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B cannot read Customer A charging events | — | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/charging/sessions/{id}/live` | JWT | Authenticated | PASS: 401 | — | Not assessed here | — | — | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/charging/sessions/{id}/summary` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B cannot read Customer A charging summary | — | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/charging/sessions/{id}` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B cannot read Customer A charging session | — | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/stations/{stationId}/reservation-slots` | Public | — | — | — | — | — | — | BLOCKED: physical charger reservation acceptance not field-tested |
| GET | `/api/v1/reservations` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B reservations exclude Customer A reservation | — | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| POST | `/api/v1/reservations` | JWT | Authenticated | PASS: 401 | — | Not assessed here | — | — | BLOCKED: physical charger reservation acceptance not field-tested |
| GET | `/api/v1/reservations/notifications` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B cannot read Customer A in-app notices | — | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/reservations/{id}` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B cannot read Customer A reservation | — | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/reservations/{id}/events` | JWT | Authenticated | PASS: 401 | — | PASS: Customer B cannot read Customer A event history | — | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| POST | `/api/v1/reservations/{id}/cancel` | JWT | Authenticated | PASS: 401 | — | Not assessed here | — | — | BLOCKED: physical charger reservation acceptance not field-tested |
| POST | `/api/v1/charging/sessions/start` | JWT | Authenticated | PASS: 401 | — | Not assessed here | — | — | BLOCKED: real charger hardware acceptance not field-tested |
| POST | `/api/v1/charging/sessions/{id}/stop` | JWT | Authenticated | PASS: 401 | — | Not assessed here | — | — | BLOCKED: real charger hardware acceptance not field-tested |
| GET | `/api/v1/admin/dashboard` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | — | — | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/admin/stats` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | — | — | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/admin/ocpp/operations` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | — | — | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/admin/reports` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | — | — | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/admin/reports/charging` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | — | — | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/admin/reports/stations` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | — | — | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/admin/reports/revenue` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | — | — | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/admin/users` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Overflow pagination limit rejected before read | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/admin/users/{id}` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Invalid resource UUID rejected before action | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| PATCH | `/api/v1/admin/users/{id}/status` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Invalid resource UUID rejected before action | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/admin/organizations` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Overflow pagination limit rejected before read | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| POST | `/api/v1/admin/organizations` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | — | — | BLOCKED: route-specific security cases incomplete |
| PATCH | `/api/v1/admin/organizations/{id}/verify` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Invalid resource UUID rejected before action | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| PATCH | `/api/v1/admin/organizations/{id}/settings` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Invalid resource UUID rejected before action | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/admin/stations` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Overflow pagination limit rejected before read | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| POST | `/api/v1/admin/stations` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | — | — | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/admin/stations/{id}` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Invalid resource UUID rejected before action | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| PATCH | `/api/v1/admin/stations/{id}` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Invalid resource UUID rejected before action | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| POST | `/api/v1/admin/stations/{id}/hours` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Invalid resource UUID rejected before action | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| POST | `/api/v1/admin/stations/{id}/closures` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Invalid resource UUID rejected before action | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/admin/chargers` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Overflow pagination limit rejected before read | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| POST | `/api/v1/admin/chargers` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | — | — | BLOCKED: route-specific security cases incomplete |
| POST | `/api/v1/admin/chargers/{id}/commission` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Invalid resource UUID rejected before action | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| POST | `/api/v1/admin/chargers/{id}/capabilities` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Invalid resource UUID rejected before action | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| POST | `/api/v1/admin/chargers/{id}/evses` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Invalid resource UUID rejected before action | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| POST | `/api/v1/admin/chargers/{id}/connectors` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Invalid resource UUID rejected before action | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| POST | `/api/v1/admin/qr` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | — | — | BLOCKED: route-specific security cases incomplete |
| POST | `/api/v1/admin/qr/{id}/rotate` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Invalid resource UUID rejected before action | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| POST | `/api/v1/admin/qr/{id}/revoke` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Invalid resource UUID rejected before action | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| POST | `/api/v1/admin/tariffs` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | — | — | BLOCKED: route-specific security cases incomplete |
| POST | `/api/v1/admin/tariffs/assignments` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | — | — | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/admin/organizations/{id}` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Invalid resource UUID rejected before action | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| PATCH | `/api/v1/admin/organizations/{id}/status` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Invalid resource UUID rejected before action | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| PATCH | `/api/v1/admin/stations/{id}/status` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Invalid resource UUID rejected before action | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/admin/stations/{id}/reservation-policy` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Invalid resource UUID rejected before action | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| PATCH | `/api/v1/admin/stations/{id}/reservation-policy` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Invalid resource UUID rejected before action | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/admin/reservations` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Overflow pagination limit rejected before read | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/admin/reservations/{id}` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Invalid resource UUID rejected before action | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/admin/chargers/{id}` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Invalid resource UUID rejected before action | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/admin/chargers/{id}/status` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Invalid resource UUID rejected before action | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/admin/charging/sessions` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Overflow pagination limit rejected before read | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/admin/charging/sessions/{id}` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Invalid resource UUID rejected before action | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/admin/payments` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Overflow pagination limit rejected before read | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/admin/wallet/transactions` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Overflow pagination limit rejected before read | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/admin/invoices` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Overflow pagination limit rejected before read | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/admin/reviews` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Overflow pagination limit rejected before read | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| PATCH | `/api/v1/admin/reviews/{id}/status` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Invalid resource UUID rejected before action | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/admin/support/tickets` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Overflow pagination limit rejected before read | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/admin/support/tickets/{id}` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Invalid resource UUID rejected before action | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| PATCH | `/api/v1/admin/support/tickets/{id}` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Invalid resource UUID rejected before action | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| POST | `/api/v1/admin/support/tickets/{id}/messages` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Invalid resource UUID rejected before action | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
| GET | `/api/v1/admin/audit-logs` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | PASS: Overflow pagination limit rejected before read | scripts/verify-customer-http.ts | BLOCKED: route-specific security cases incomplete |
