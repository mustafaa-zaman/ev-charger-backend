# Organization finance: commission, statements and manual payouts

This contract covers what the platform keeps from each customer payment, what it owes each
organization, and how a completed bank transfer is recorded. The backend never moves money to an
organization. Automated payouts, withdrawal requests and beneficiary management are not included.

## Commission rate

- One rate per organization, 0 to 100 percent with up to four decimals, set only by a Super Admin.
- No rate means **not configured**, which is different from `0`. Nothing is assumed.
- The rate is stored on an invoice when it is issued. A later change affects only later invoices.
- While an organization is not configured, customers charge and pay normally, no earnings are
  posted, and collected invoices appear in `GET /admin/finance/unreconciled` with the reason
  `NO_COMMISSION_TERMS`. Setting a rate does not change those invoices, including invoices issued
  before this feature. They need a commercial decision outside the system.
- `ENTRY_MISSING` in the same report means an invoice has a rate but its entry is absent. This
  should never happen; investigate it.

## Entries

| Type | Created when | Effect on the balance |
| --- | --- | --- |
| `SETTLEMENT` | A wallet or provider payment settles an invoice | Adds collected amount minus commission |
| `REFUND` | Collected money returns to the customer wallet | Takes back the same share |
| `PAYOUT` | An administrator records a completed bank transfer | Subtracts the transfer |
| `PAYOUT_REVERSAL` | A payout was returned, failed or recorded wrongly | Adds the payout back |

- A wallet top-up is not income. Earnings start when an invoice is settled.
- An unpaid credit note creates no entry. A retained cancellation or no-show fee stays earned.
- Entries post in the same transaction as the payment or refund and are never changed or deleted.

### Calculation

For an invoice with total `G`, tax `T` and rate `R`, where `C` is the amount collected so far
after refunds:

```text
tax(C)        = round(C * T / G, 6)
commission(C) = round((C - tax(C)) * R / 100, 6)
payable(C)    = C - commission(C)
```

Each entry posts the difference from what is already posted for the invoice. Partial payments and
refunds therefore add up exactly, and a full refund returns to zero.

Example: price 100.00, tax 18.00, rate 10 percent.

| Event | Gross | Tax | Commission | Organization payable |
| --- | --- | --- | --- | --- |
| Customer pays 118.00 | 118.000000 | 18.000000 | 10.000000 | 108.000000 |
| Full refund | -118.000000 | -18.000000 | -10.000000 | -108.000000 |

- Commission applies to the amount before tax. Customer tax stays in the organization's payable,
  because the invoice names the organization as supplier.
- Payment gateway cost is not deducted.
- Totals are kept per organization and currency and are never converted or combined.

## Monthly statements

- A statement covers one calendar month in the organization's timezone. The first is the month of
  the first entry and opens at zero.
- Statements close in order without gaps. Each one starts where the previous ended, also after a
  timezone change, and carries the previous closing balance, which may be negative.
- A worker checks for completed months every ten minutes. `POST /admin/finance/statements` does
  the same on request; repeating it returns the existing statement.
- A closed statement never changes. A later refund or payout belongs to the period it is posted in.

## Payouts

The administrator makes the transfer at the bank first and records it afterwards.

**Outstanding payable** is the closing balance of the statement, minus later payouts, plus later
reversals, minus later refunds of earnings from closed months. New earnings wait for their own
statement. **Eligible payout amount** is the outstanding amount rounded down to whole minor units
of the currency, or zero when the statement already has an active payout.

- One active payout per statement. A smaller amount is allowed and the rest carries forward.
- The bank time must be after the end of the statement month and not in the future.
- A transfer completed before a customer refund may exceed the present eligible amount. It is
  accepted only with a `reason`, and only if the amount was eligible at the bank time.
- A bank reference can be used once across all organizations. Case, spaces and punctuation are
  ignored in the comparison.

| Reversal type | Use | `bankEventAt` | Original reference |
| --- | --- | --- | --- |
| `RETURNED` | The bank sent the money back | Required | Stays used |
| `FAILED` | The bank rejected the transfer | Required | Stays used |
| `RECORDED_IN_ERROR` | Wrong organization, amount or reference | Not accepted | Can be recorded again |

A reversal always needs its own reference and a reason. The backend has no bank connection: the
administrator is responsible for checking the reference, amount and time on the bank statement.

## Access

- Super Admin: all `/api/v1/admin` routes below.
- OWNER: read-only `/api/v1/organizations/:organizationId/finance` routes for the own
  organization, with the existing permission `org.reports.finance.read`.
- MANAGER, OPERATOR and customers: no access. Row level security applies the same limits.
- Rate changes, statement finalization, payouts, reversals and CSV exports write `audit_logs`.

## Routes

Super Admin, under `/api/v1/admin`:

| Method | Path | Input |
| --- | --- | --- |
| GET, PATCH | `/organizations/:id/commission` | `{commissionRatePercent:"12.5"}` |
| GET | `/finance/organizations` | `page`, `limit` |
| GET | `/finance/entries` | `page`, `limit`, `sortOrder`, `type`, `currency`, `organizationId`, `stationId`, `statementId`, `from` with `to` |
| GET | `/finance/entries/:id` | |
| GET | `/finance/stations` | `from` and `to` (required, at most 366 days), `page`, `limit`, `currency`, `organizationId` |
| GET | `/finance/unreconciled` | `page`, `limit`, `organizationId` |
| GET | `/finance/statements` | `page`, `limit`, `sortOrder`, `currency`, `organizationId` |
| GET | `/finance/statements/preview` | `organizationId`, `currency` (defaults to the organization currency) |
| GET | `/finance/statements/:id`, `/finance/statements/:id/export` | |
| POST | `/finance/statements` | `{organizationId,currency,statementMonth:"2026-11"}` |
| POST | `/finance/statements/:id/payout` | `{organizationId,currency,amount,bankReference,bankEventAt,reason?,idempotencyKey}` |
| POST | `/finance/payouts/:id/reversal` | `{reversalType,bankReference,bankEventAt?,reason,idempotencyKey}` |

Organization owner, all GET, under `/api/v1/organizations/:organizationId/finance`: `/summary`,
`/entries`, `/stations`, `/statements`, `/statements/:statementId` and
`/statements/:statementId/export`, with the same filters except `organizationId`.

Responses use the normal envelope, and lists add `meta`. The CSV export returns a file. It holds
the statement totals, an empty line and one line per entry, up to 50,000 entries. Swagger lists
every response field.

| Status | Codes |
| --- | --- |
| 400 | `PAYOUT_AMOUNT_INVALID`, `BANK_EVENT_TIME_INVALID`, `INVALID_REPORT_WINDOW` |
| 404 | `ORGANIZATION_NOT_FOUND`, `STATEMENT_NOT_FOUND`, `FINANCIAL_ENTRY_NOT_FOUND`, `PAYOUT_NOT_FOUND`, `ORGANIZATION_RESOURCE_NOT_FOUND` (owner routes) |
| 409 | `STATEMENT_PERIOD_OPEN`, `STATEMENT_OUT_OF_ORDER`, `STATEMENT_ALREADY_PAID`, `PAYOUT_EXCEEDS_ELIGIBLE_BALANCE`, `PAYOUT_STATEMENT_MISMATCH`, `PAYOUT_ALREADY_REVERSED`, `BANK_REFERENCE_ALREADY_RECORDED`, `IDEMPOTENCY_CONFLICT`, `FINANCE_EXPORT_TOO_LARGE` |

## Frontend guide

- Money is a six-decimal string and may be negative. Never convert it to a floating point number
  or recalculate tax, commission or balances.
- Show "Not configured" when `configured` is `false`. Do not show it as 0 percent.
- `/finance/summary` returns `accounts`, one per currency. `closingBalance` there is the present
  balance including the open month, so do not label it as ready to pay. Use
  `eligiblePayoutAmount` of a statement for that.
- `periodEnd` is exclusive. Show months with the returned `statementMonth` and `timezone`.
- Create the `idempotencyKey` when the payout form opens (8 to 120 characters: letters, digits,
  `:`, `_`, `-`) and send the same key when retrying the same form. A new form needs a new key.
- Send `bankEventAt` with `Z` or an explicit UTC offset.
- Label the payout action "Record completed transfer", not "Pay".
- After `PAYOUT_EXCEEDS_ELIGIBLE_BALANCE`, reload the statement. Ask for a `reason` only if the
  transfer was completed before a customer refund reduced the balance.
- Payout history is `GET .../entries?type=PAYOUT`. `reversedByEntryId` marks a reversed payout.
- `reason` and `bankReference` are visible to the organization owner.
- Download the CSV with the bearer token and save the response as a file; it has no envelope.

## Activation

1. Apply migration `20261230010000_organization_commission_payouts` with the migration role, then
   run the existing grant procedure for the runtime role.
2. Have an accountant confirm the tax treatment above and any tax on the platform's commission.
3. Set the agreed rate for each organization. Earnings start with the next invoice issued.
4. Review `/admin/finance/unreconciled` after activation.
