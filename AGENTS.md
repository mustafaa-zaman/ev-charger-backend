# Backend development instructions

Read [engineering standards](docs/ENGINEERING-STANDARDS.md) and [project rules](docs/RULES.md) before changing this repository. These instructions apply to this NestJS, Fastify, TypeScript, Prisma and PostgreSQL backend.

## Architecture and contracts

- Keep controllers responsible for routing, validation and delegation; put focused business behavior in services. Share pure utilities through neutral modules. Preserve dependency injection and avoid circular dependencies, duplicate business logic and speculative abstractions.
- Preserve the existing architecture, module boundaries, business flows and API contracts. Inspect existing implementations and reusable helpers before writing code; do not duplicate calculations, validators, response mappings or authorization logic.
- Use descriptive names, consistent TypeScript formatting, strict types and focused services. Do not introduce `any`, unsafe type assertions, TypeScript suppression or disabled lint rules to bypass errors.
- Use snake_case for database identifiers, camelCase for new HTTP fields and TypeScript members, PascalCase for classes and DTOs, and clear uppercase names for constants. Map database records into typed API responses. Preserve legacy fields and existing input formats unless a change is approved.
- For each new or changed HTTP API, verify its method, authentication, permissions, DTO validation, typed nested response, status codes, pagination, Swagger schema, API documentation and actual HTTP tests. Reuse `ApiException`, `ApiDataResponse`, `ApiResponseInterceptor`, `HttpExceptionFilter`, `paginated()` and transaction helpers. The normal JSON envelope is `success`, `message`, `data` and optional `meta`; health, SSE, PDFs, webhooks and protocols have intentional exceptions.
- Preserve backward compatibility. Never silently rename fields or change their types, precision, status codes or validation requirements. Every new or modified API needs accurate DTOs, Swagger schemas, permissions, validation and regression tests; register every new test in the appropriate CI suite.
- Use Decimal and decimal strings for money, with six decimal places in new monetary contracts where applicable. Preserve existing tax, energy and power precision. Validate HTTP absolute instants with the shared RFC 3339-compatible validator: require `Z` or an explicit UTC offset, store the same instant and return UTC. Keep `HH:mm:ss` local operating-hour responses and `YYYY-MM-DD` calendar dates distinct. Do not hardcode country, currency, tax or timezone.

## Security and database

- Do not add tables, columns, indexes, RLS policies or migrations without approval. Never edit an applied migration. Preserve ownership, RLS, permissions, transaction boundaries, lock order, idempotency and audit evidence. Never expose credentials, QR secrets or provider payloads.
- Obtain explicit approval before changing charging, OCPP, reservations, payments, wallet, tax, authentication, authorization, database schema, RLS, concurrency locks, dependencies or infrastructure behavior.
- Use only isolated disposable databases for destructive tests. Never run destructive tests against production or live databases. Audit configuration updates with relevant prior and new values in the same transaction, without sensitive data.
- Reuse settings and other data already resolved inside a transaction. Require measured query plans and lock effects before optimizing database queries; preserve physically tested charging and reservation flows.

## Workflow

1. Verify the branch and baseline; inspect the implementation, related contracts and tests.
2. State acceptance criteria and reproduce the reported defect. Identify existing helpers and affected business rules.
3. Make the smallest scoped change, add meaningful regression tests and preserve backward compatibility.
4. Run affected tests and applicable regression suites. Review the complete diff and report actual evidence, limitations and database/security impact.

Do not create or switch branches, commit, push, merge or deploy without authorization. Report unrelated findings separately instead of implementing them.

Do not implement unrelated findings, weaken assertions or business requirements to make tests pass. Green CI does not establish every business edge case. Never claim a test ran unless it did.
