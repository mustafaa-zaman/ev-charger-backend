# Payment, wallet and organization finance design

Status: proposed on `feature/payment-wallet-organization-finance`. No migration in this document has been applied to production. Live provider payments, pooled wallet spending and Route transfers remain disabled until the commercial and compliance gates below are met.

Implementation checkpoint: the provider-neutral Razorpay adapter now creates and fetches orders, fetches and captures payments, creates and fetches refunds, and verifies checkout and raw webhook signatures. A test-key-only Route adapter supports payment-linked held transfers, transfer lookup and reversal, with strict source/recipient/amount checks; it is not wired to any payout workflow. A wallet top-up checkout, confirmation and raw-body webhook path can be enabled only in a non-production runtime with test credentials. Payment capture is fetched from Razorpay before exactly one wallet credit and balanced ledger posting. Test-only wallet debits can settle an issued charging or reservation invoice, including exact six-decimal partial payments; direct provider invoice payment remains disabled. Wallet holds are enforced in the proposed database migration, and the customer wallet response includes held and available balances. No Route transfer or live payout operation is active.

## Existing boundary

### Test-mode API checkpoint

`POST /api/v1/payments/intents` accepts an authenticated `WALLET_TOPUP` request with `amount` (INR major units, 2 decimal places, 1.00–10,000.00), `currency: INR` and `idempotencyKey`. With `PAYMENT_TEST_MODE_ENABLED=true`, a non-production runtime, local disposable PostgreSQL and complete `rzp_test_` credentials, it returns `intentId`, `provider`, the public test `keyId`, trusted `orderId`, `amountMinor`, `currency` and `status`. Existing `CHARGING` and `RESERVATION` purposes remain fail-closed until their server-derived invoice workflows are complete. With the default flag, all intent creation still returns 503.

`POST /api/v1/payments/confirm` accepts the authenticated owner’s `intentId`, `paymentId` and checkout `signature`. A valid signature alone returns no credit; the backend fetches and matches captured provider state before crediting exactly once. A verified provider failure is recorded without wallet credit; a later verified capture of the same attempt can advance it safely, and delayed failure events cannot reverse a captured credit. `POST /api/v1/payments/webhooks/razorpay` is public only to receive Razorpay’s webhook; it requires valid raw-body HMAC, event ID and fetched provider state. Stored event payloads contain only the payment ID. The endpoint returns 503 when test mode is off.

`POST /api/v1/payments/invoices/{id}/wallet-settle` accepts an authenticated invoice owner’s `idempotencyKey` and optional six-decimal partial `amount`. In test mode only, it locks the wallet and issued invoice, excludes active holds from spendable balance, posts an exact debit, applies one settlement, records a balanced ledger group and advances the invoice to `PARTIALLY_PAID` or `PAID`. Repeated requests with the same key return the existing result; mismatched replays are rejected. It does not change charging or reservation state.

This is a test-mode checkpoint, not a live top-up launch. Provider-specific sandbox testing still requires the owner’s secure test-credential path. Webhook event replay and provider reconciliation beyond captured wallet top-ups remain in progress.

Reuse `payment_methods`, `payment_intents`, `payments`, `payment_webhook_events`, `refunds`, `wallets`, `wallet_transactions`, `financial_ledger_entries`, `invoices`, `invoice_items`, `invoice_settlements`, `credit_notes`, `organizations`, `organization_settings`, `platform_settings`, `stations`, `reservations` and `charging_sessions`. Keep the OCPP physical lifecycle and the charging invoice accrual path unchanged. `POST /payments/intents` returns 503 by default and accepts only bounded wallet top-ups in the isolated test mode; business payment amounts must be server-derived before those purposes can be enabled. Existing SQL triggers cap captured allocations/refunds and serialize nonnegative wallet postings; new code must work with those guards.

```mermaid
erDiagram
  organizations ||--o{ stations : owns
  organizations ||--o{ organization_payment_accounts : has
  organizations ||--o{ organization_settlement_policies : configures
  organizations ||--o{ organization_earnings : earns
  stations ||--o{ charging_sessions : hosts
  charging_sessions ||--o{ invoices : bills
  reservations ||--o{ invoices : bills
  payment_intents ||--o{ payments : attempts
  payment_intents ||--o| provider_orders : creates
  payments ||--o{ refunds : refunds
  payments ||--o{ invoice_settlements : funds
  wallets ||--o{ wallet_transactions : posts
  wallets ||--o{ wallet_holds : reserves
  wallet_transactions ||--o{ invoice_settlements : funds
  invoices ||--o{ invoice_settlements : receives
  invoices ||--o{ credit_notes : credits
  invoices ||--o{ organization_earnings : allocates
  organization_earnings ||--o{ provider_transfers : settles
  organization_payment_accounts ||--o{ provider_transfers : receives
  provider_transfers ||--o{ provider_settlement_records : reconciles
```

## Proposed additions and rationale

| Addition | Minimum fields and relationship | Constraints, uniqueness and indexes | Reason |
| --- | --- | --- | --- |
| `provider_orders` | `id`, composite `(payment_intent_id,user_id,currency)` FK, provider, attempt number, provider order ID, receipt, amount minor units, currency, status, created/updated timestamps | unique intent/provider/attempt, provider/order ID and provider/receipt; positive amount; created/paid requires order ID; index status/updated; never create another attempt while capture is unresolved | Preserve the trusted order ID and immutable checkout amount independent of payment attempts. Do not rely on a client submitted order ID. |
| `payments` columns | no table; add provider payment uniqueness | partial unique `(provider, provider_payment_id)` when nonnull; index `(provider, provider_order_id)` | Prevent duplicate capture records across webhook and synchronous verification. |
| `refunds` columns | no table; add provider refund uniqueness | partial unique `(provider, provider_refund_id)` when nonnull | Idempotent refund reconciliation. |
| `wallet_holds` | `id`, composite wallet owner/currency FK, charging session or reservation owner FK, amount, status, expires_at, released_at, idempotency_key; optional `wallet_transactions.wallet_hold_id` composite FK | positive amount; exactly one purpose FK; unique `(wallet_id,idempotency_key)`; one posted debit per hold; index active holds by wallet; deferred consumed-hold debit check | A pending prepaid charging budget must reserve funds without fabricating a posted debit. `available = balance_cached - active holds`, locked on the wallet row. Expiry alone never releases an uncertain physical session. |
| `organization_payment_accounts` | organization FK, provider, linked account ID, KYC state, masked bank descriptor, verified_at, status | unique provider/linked account; unique active organization/provider account; no raw bank account or secrets; index organization/status | Route destinations and KYC state; verified payout evidence only. |
| `organization_settlement_policies` | organization FK, currency, commission basis points, fixed fee, gateway fee allocation, settlement frequency, effective_from/to, configured_by | nonnegative bounded rates/fees, nonoverlapping effective windows; index `(organization_id,currency,effective_from)` | Versioned policy so later edits cannot reprice historical earnings. Platform settings hold country/provider activation; org policy can restrict only. |
| `organization_earnings` | invoice FK, organization FK, station FK, policy FK nullable, currency, gross/credit/commission/fees/net decimal(20,6), funding source, status, snapshot JSON, idempotency key | unique `(invoice_id, funding_source, idempotency_key)`; nonnegative monetary fields; net equation check; station ownership checked through the source charging session or reservation in a deferred trigger; index org/station/date/status | Invoice-level immutable allocation after verified settlement. Never allocate from wallet top-up. Platform-owned invoices can have earnings without third-party transfer. |
| `provider_transfers` | earning FK, payment account FK, provider transfer ID, amount minor units, currency, status, idempotency key, attempted/confirmed timestamps | unique provider/transfer ID; unique earning/idempotency; positive amount; cap cumulative transfers to net allocated; index status/updated | Durable retries and explicit transfer state. Wallet-funded Route transfers stay disabled until permitted funding path is confirmed. |
| `provider_settlement_records` | transfer FK, provider settlement ID, bank UTR masked/reference, amount minor units, currency, status, settled_at, source event ID | unique provider/settlement/transfer; index transfer/status/settled_at | Separate transfer acceptance from verified bank settlement; retain reversal/failed evidence. |

Payment disputes are not added in the first migration: retain provider event references and mark a payment under review while the dispute workflow is specified. Do not infer that a chargeback is a normal refund. `financial_ledger_entries` remains the common double-entry record; each posting group must balance by currency in one transaction. No duplicate invoice or wallet model is introduced.

## Data and concurrency invariants

1. A business intent resolves an owned invoice, reservation or wallet on the server. Charging and reservation collection is based on an issued invoice/outstanding balance; top-up is the only client specified amount, bounded by configured limits. A single provider order freezes amount and currency. For INR, round the payable amount once to two decimals using decimal half-up, convert to integer paise, and preserve six-decimal energy and tax evidence in the invoice. Any residual rounding adjustment is explicit in invoice evidence; never mutate an issued invoice silently.
2. Verify checkout HMAC against the server-stored order ID; verify webhook HMAC over the original raw bytes using a different secret; compare digests in constant time. A verified signature is not proof of capture. Fetch provider state and match order, amount, currency and capture before crediting a wallet or settling an invoice. Deduplicate using provider event ID and payment ID; allow out-of-order events without state regression.
3. Lock the wallet row before inserting an active hold or posted debit. Available balance excludes active holds. Extend the existing wallet posting trigger so a debit cannot consume a different active hold; consuming its own hold and the debit must occur in one transaction. Release a hold only after verified completion/cancellation and physical uncertainty clearance. Existing database triggers remain authoritative for posted debit nonnegativity and top-up credit uniqueness. Credit/refund/reversal ledger groups must balance and retain source references.
4. Lock invoice and funding source for a settlement. Existing database guards cap settlement and refund funding. Update invoice `ISSUED`/`PARTIALLY_PAID`/`PAID` from `grand_total - settlements - credit_notes`; keep immutable invoice amount. A provider refund against an allocated source requires corresponding invoice credit/reversal workflow first.
5. Derive organization and station from the invoice's charging session or reservation, never from a client field. Snapshot commission, fee allocation, provider funding and currency at allocation time. Mark transfer accepted only on provider evidence; mark bank settled only on settlement reconciliation evidence. Deduplicate and cap reversals. Never transfer at wallet top-up.
6. Methods are capabilities from the selected provider and platform policy, filtered by country/currency and org restrictions. No new provider can implicitly enable a method or wallet mode. Live activation and cross-organization wallet use default off.

## Access and RLS

Customer may select only their own intents, payments, wallet, holds, invoices and settlements. Internal capture/webhook reconciliation writes use the existing restricted service role and audited service path. Organization finance reads require active membership and explicit finance permission, and are restricted to `app.organization_id`; platform finance reads require platform admin. New org tables have RLS enabled with forced policies matching the current tenant context, with no customer-readable bank/provider identifiers. Provider event payloads must be allowlisted and must never contain card details, authorization headers, checkout signatures, UPI PINs or bank account numbers. Public webhook endpoint authenticates by HMAC and never trusts bearer identity.

## Migration and rollback plan

The proposed migration is additive: create new tables/FKs/checks/indexes/RLS with no live feature flag change; add partial unique indexes to existing provider identifiers after duplicate detection on a disposable DB. Backfill only from verified historical provider records, otherwise leave new relations empty. Validate constraints and RLS using isolated migrated PostgreSQL and cross-tenant tests. Production application remains on existing deferred billing until separately approved. Rollback is application feature deactivation and old-release deployment; do not drop financial evidence tables after transactions exist. Destructive schema rollback requires a separately approved retention and reconciliation plan. No production migration is part of this PR execution.

## External activation gates

Razorpay test and live keys, webhook secret, enabled instruments, Route access, linked account KYC, settlement terms and approved Indian wallet/PPI model are external dependencies. The [RBI's current PPI directions](https://www.rbi.org.in/scripts/FS_Notification.aspx?Id=12156&Mode=0&fn=9) distinguish closed-system value from third-party acceptance. A [2026 proposal](https://rbi.org.in/scripts/BS_PressReleaseDisplay.aspx?prid=62602) is a draft and must not be treated as effective law. Route documentation says [transfers are INR only](https://razorpay.com/docs/api/payments/route/fetch-transfers-for-a-settlement/?preferred-country=IN). Razorpay's [security checklist](https://security.razorpay.com/security/checklist/) requires trusted order IDs and server-side signature verification. Commercial and legal review must approve the actual multi-organization fund flow before live wallet or transfer flags are enabled.

Razorpay's [Route eligibility page](https://razorpay.com/docs/payments/route/) also requires provider-reviewed turnover evidence and payer-payee transparency before access. Linked account creation or test-mode API success does not establish eligibility for live organization settlement.

## Customer flow comparison

The named apps establish product expectations, not a transferable payment or regulatory license. [IONAGE](https://www.ionage.in/products/app) advertises one wallet across charging networks; [ElectricPe](https://electricpe.com/app) likewise advertises cross-network wallet payment and charging history. [eHUB by MG](https://corp.mgmotor.co.in/innovation) describes discovery, reservations and in-app payment, while its [brochure](https://dealers.mgmotor.co.in/files/banner_images/349472/978_1734166394_zsev.pdf#page=33) says QR, reservation and payment are available for select CPOs. [Statiq](https://www.statiq.in/blog/2023/06/12/how-to-book-ev-charging-from-the-statiq-app/) describes wallet top-up by UPI, cards, net banking and external wallets. Consequently, the customer option response must reflect actual provider and CPO capabilities, and a cross-organization STOSHI wallet must remain off pending approval of its own operating model.
