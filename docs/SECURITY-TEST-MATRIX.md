# Route Security Test Matrix

Generated from the actual NestJS OpenAPI document by `scripts/verify-customer-http.ts`.
PASS records only the asserted anonymous or platform-role boundary. Ownership,
cross-tenant, negative-input, concurrency, and side-effect coverage require
separate route-specific proof; BLOCKED means the full security gate is incomplete.

Routes: 101; anonymous denials: 81; admin role denials: 30.

| Method | Route | Auth | Role | Anonymous test | Role test | Ownership | Full gate |
| --- | --- | --- | --- | --- | --- | --- | --- |
| GET | `/api/v1/health/live` | Public | — | — | — | — | BLOCKED |
| GET | `/api/v1/health/ready` | Public | — | — | — | — | BLOCKED |
| POST | `/api/v1/auth/otp/request` | Public | — | — | — | — | BLOCKED |
| POST | `/api/v1/auth/otp/verify` | Public | — | — | — | — | BLOCKED |
| POST | `/api/v1/auth/social/nonce` | Public | — | — | — | — | BLOCKED |
| POST | `/api/v1/auth/social` | Public | — | — | — | — | BLOCKED |
| POST | `/api/v1/auth/social/link` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| POST | `/api/v1/auth/refresh` | Public | — | — | — | — | BLOCKED |
| POST | `/api/v1/auth/logout` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| GET | `/api/v1/users/me` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| PATCH | `/api/v1/users/me` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| DELETE | `/api/v1/users/me` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| GET | `/api/v1/users/me/sessions` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| DELETE | `/api/v1/users/me/sessions/{id}` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| GET | `/api/v1/vehicles` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| POST | `/api/v1/vehicles` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| GET | `/api/v1/vehicles/{id}` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| PATCH | `/api/v1/vehicles/{id}` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| DELETE | `/api/v1/vehicles/{id}` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| PATCH | `/api/v1/vehicles/{id}/default` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| GET | `/api/v1/stations/nearby` | Public | — | — | — | — | BLOCKED |
| GET | `/api/v1/stations/favorites` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| GET | `/api/v1/stations` | Public | — | — | — | — | BLOCKED |
| GET | `/api/v1/stations/{id}` | Public | — | — | — | — | BLOCKED |
| GET | `/api/v1/stations/{id}/chargers` | Public | — | — | — | — | BLOCKED |
| GET | `/api/v1/stations/{id}/connectors` | Public | — | — | — | — | BLOCKED |
| GET | `/api/v1/stations/{id}/evses` | Public | — | — | — | — | BLOCKED |
| GET | `/api/v1/stations/{id}/compatibility` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| GET | `/api/v1/stations/{id}/availability` | Public | — | — | — | — | BLOCKED |
| GET | `/api/v1/stations/{id}/tariffs` | Public | — | — | — | — | BLOCKED |
| POST | `/api/v1/stations/{id}/favorite` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| DELETE | `/api/v1/stations/{id}/favorite` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| GET | `/api/v1/tariffs/{id}` | Public | — | — | — | — | BLOCKED |
| GET | `/api/v1/chargers/{id}/status` | Public | — | — | — | — | BLOCKED |
| GET | `/api/v1/users/me/favorites` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| POST | `/api/v1/users/me/favorites` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| DELETE | `/api/v1/users/me/favorites/{stationId}` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| GET | `/api/v1/wallet` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| GET | `/api/v1/wallet/transactions` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| GET | `/api/v1/wallet/transactions/{id}` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| GET | `/api/v1/payment-methods` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| POST | `/api/v1/payments/intents` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| GET | `/api/v1/payments/history` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| GET | `/api/v1/payments/{id}` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| GET | `/api/v1/invoices` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| GET | `/api/v1/invoices/{id}/download` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| GET | `/api/v1/invoices/{id}` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| GET | `/api/v1/stations/{stationId}/reviews` | Public | — | — | — | — | BLOCKED |
| POST | `/api/v1/stations/{stationId}/reviews` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| PATCH | `/api/v1/reviews/{id}` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| DELETE | `/api/v1/reviews/{id}` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| GET | `/api/v1/support/tickets` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| POST | `/api/v1/support/tickets` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| GET | `/api/v1/support/tickets/{id}` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| POST | `/api/v1/support/tickets/{id}/messages` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| GET | `/api/v1/promotions` | Public | — | — | — | — | BLOCKED |
| POST | `/api/v1/coupons/validate` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| POST | `/api/v1/charging/qr/resolve` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| POST | `/api/v1/charging/sessions/start` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| POST | `/api/v1/charging/sessions/{id}/stop` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| GET | `/api/v1/charging/sessions` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| GET | `/api/v1/charging/sessions/{id}/meter-values` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| GET | `/api/v1/charging/sessions/{id}/events` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| GET | `/api/v1/charging/sessions/{id}/live` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| GET | `/api/v1/charging/sessions/{id}/summary` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| GET | `/api/v1/charging/sessions/{id}` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| GET | `/api/v1/stations/{stationId}/reservation-slots` | Public | — | — | — | — | BLOCKED |
| GET | `/api/v1/reservations` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| POST | `/api/v1/reservations` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| GET | `/api/v1/reservations/{id}` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| POST | `/api/v1/reservations/{id}/cancel` | JWT | Authenticated | PASS: 401 | — | Not assessed here | BLOCKED |
| GET | `/api/v1/admin/dashboard` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | BLOCKED |
| GET | `/api/v1/admin/stats` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | BLOCKED |
| GET | `/api/v1/admin/reports` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | BLOCKED |
| GET | `/api/v1/admin/reports/charging` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | BLOCKED |
| GET | `/api/v1/admin/reports/stations` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | BLOCKED |
| GET | `/api/v1/admin/reports/revenue` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | BLOCKED |
| GET | `/api/v1/admin/users` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | BLOCKED |
| GET | `/api/v1/admin/users/{id}` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | BLOCKED |
| PATCH | `/api/v1/admin/users/{id}/status` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | BLOCKED |
| GET | `/api/v1/admin/organizations` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | BLOCKED |
| GET | `/api/v1/admin/organizations/{id}` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | BLOCKED |
| PATCH | `/api/v1/admin/organizations/{id}/status` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | BLOCKED |
| GET | `/api/v1/admin/stations` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | BLOCKED |
| GET | `/api/v1/admin/stations/{id}` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | BLOCKED |
| PATCH | `/api/v1/admin/stations/{id}/status` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | BLOCKED |
| GET | `/api/v1/admin/chargers` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | BLOCKED |
| GET | `/api/v1/admin/chargers/{id}` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | BLOCKED |
| GET | `/api/v1/admin/chargers/{id}/status` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | BLOCKED |
| GET | `/api/v1/admin/charging/sessions` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | BLOCKED |
| GET | `/api/v1/admin/charging/sessions/{id}` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | BLOCKED |
| GET | `/api/v1/admin/payments` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | BLOCKED |
| GET | `/api/v1/admin/wallet/transactions` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | BLOCKED |
| GET | `/api/v1/admin/invoices` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | BLOCKED |
| GET | `/api/v1/admin/reviews` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | BLOCKED |
| PATCH | `/api/v1/admin/reviews/{id}/status` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | BLOCKED |
| GET | `/api/v1/admin/support/tickets` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | BLOCKED |
| GET | `/api/v1/admin/support/tickets/{id}` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | BLOCKED |
| PATCH | `/api/v1/admin/support/tickets/{id}` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | BLOCKED |
| POST | `/api/v1/admin/support/tickets/{id}/messages` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | BLOCKED |
| GET | `/api/v1/admin/audit-logs` | JWT | SUPER_ADMIN | PASS: 401 | PASS: customer 403 | Not assessed here | BLOCKED |
