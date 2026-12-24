# Backend development instructions

Read [engineering standards](docs/ENGINEERING-STANDARDS.md) and [project rules](docs/RULES.md) before changing this repository. These instructions apply to this NestJS, Fastify, TypeScript, Prisma and PostgreSQL backend.

## Architecture and contracts

- Keep controllers responsible for routing, validation and delegation; put focused business behavior in services. Share pure utilities through neutral modules. Preserve dependency injection and avoid circular dependencies, duplicate business logic and speculative abstractions.
- Use snake_case for database identifiers, camelCase for new HTTP fields and TypeScript members, PascalCase for classes and DTOs, and clear uppercase names for constants. Map database records into typed API responses. Preserve legacy fields and existing input formats unless a change is approved.
- For each new or changed HTTP API, verify its method, authentication, permissions, DTO validation, typed nested response, status codes, pagination, Swagger schema, API documentation and actual HTTP tests. Reuse `ApiException`, `ApiDataResponse`, `ApiResponseInterceptor`, `HttpExceptionFilter`, `paginated()` and transaction helpers. The normal JSON envelope is `success`, `message`, `data` and optional `meta`; health, SSE, PDFs, webhooks and protocols have intentional exceptions.
- Use Decimal and decimal strings for money, with six decimal places in new monetary contracts where applicable. Preserve existing tax, energy and power precision. Use ISO 8601 for absolute instants, `HH:mm:ss` for new local operating-hour responses and `YYYY-MM-DD` for calendar dates. Do not hardcode country, currency, tax or timezone.

## Security and database

- Do not add tables, columns, indexes, RLS policies or migrations without approval. Never edit an applied migration. Preserve ownership, RLS, permissions, transaction boundaries, lock order, idempotency and audit evidence. Never expose credentials, QR secrets or provider payloads.
- Use only isolated disposable databases for destructive tests. Never run destructive tests against production or live databases. Audit configuration updates with relevant prior and new values in the same transaction, without sensitive data.

## Workflow

1. Verify the branch and baseline; inspect the implementation, related contracts and tests.
2. State acceptance criteria and reproduce the reported defect. Identify existing helpers and affected business rules.
3. Make the smallest scoped change, add meaningful regression tests and preserve backward compatibility.
4. Run affected tests and applicable regression suites. Review the complete diff and report actual evidence, limitations and database/security impact.

Do not implement unrelated findings, weaken safety checks or change requirements to pass tests. Green CI does not establish every business edge case. Never claim a test ran unless it did.
