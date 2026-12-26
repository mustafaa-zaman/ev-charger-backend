# Engineering standards

The canonical instructions are in [AGENTS.md](../AGENTS.md). This document describes how to apply them in this backend. [Project rules](RULES.md) govern domain behavior.

## Before editing

Check the current branch, working tree and baseline. Read the related controller, DTO, service, migration, API contract and tests. Reproduce a reported defect and define its observable acceptance criteria. Preserve user changes and the existing module boundaries.

## API changes

Keep routes and permissions in controllers and scoped transactions in services. Validate every request field and limit pagination. Return typed, explicitly mapped responses with nested Swagger schemas. Use the existing response envelope and pagination helper. Check the generated OpenAPI operation against the actual HTTP response, including status, optional fields, nullability, decimal strings and dates. Preserve existing legacy keys with an explicit compatibility note; do not silently rename them. Update the relevant API document and HTTP/security tests in the same change.

Validate absolute datetime inputs with the shared validator: accept `Z` or a valid explicit UTC offset, reject offset-less values and invalid calendar instants, and return absolute response instants in UTC. Keep calendar dates and station-local operating hours in their existing formats. Reservation clients submit the selected slot's original UTC timestamps without another conversion.

## Data and operations

Keep financial arithmetic in Decimal and preserve six-place accounting, existing tax and quantity precision. Treat `TIMESTAMPTZ`, local operating times and calendar `DATE` values as different types. Keep RLS and ownership checks inside the transaction that reads or writes tenant data. Review lock order and idempotency before changing concurrent operations. Never edit an applied migration or test against a live database. Configuration audits record meaningful prior and new values, excluding secrets.

Reuse billing settings and other values already read in the same transaction. Use representative data and `EXPLAIN (ANALYZE, BUFFERS)` before changing a query; measure lock hold effects where the query runs under a lifecycle lock. Keep physically tested charging and reservation paths intact.

## Review and evidence

Run targeted tests, then the applicable existing regression suite on isolated databases. Review the actual diff for unrelated work and compatibility. Report what was measured, what was inferred and what remains unverified. Do not claim deployment, hardware certification or production activation from passing tests.
