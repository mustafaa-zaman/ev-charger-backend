# EV Charging Platform — Safety, Security and Anti-Hacking Checklist

**Purpose:** Defensive security requirements and threat model for the customer app, CPO/eMSP platform, hardware interfaces, partners and payments.  
**Scope:** Global direct-organization/OCPP rollout: prevention, detection, containment, audit and recovery. Independent external OCPI networks are a future integration stage. This document is not a penetration-testing exploit guide.
**Implementation note:** This is a threat model and checklist, not a claim that every control is active. Current code implements Auth/User JWT protection, Google token verification, OTP/session safeguards, database RLS and explicit platform-role checks for Super Admin oversight. Charger command, Organization/CPO dashboard and payment collection controls await their respective APIs.
**Related:** `ARCHITECTURE.md`, `DATABASE.md`, `RULES.md`.

## 1. What must be protected

- Customer accounts, personal data, phone/email, vehicles and location-related information.
- Organization boundaries, explicit platform roles, station staff assignments, operating permissions and charger ownership.
- Chargers, EVSEs and connectors, including their unique physical identities and control commands.
- Charging authorization, reservations, live session state and trusted meter readings.
- Tariff calculation, payment intents, wallet balances, refunds, invoices and financial ledger.
- Future OCPI partner credentials, external locations and roaming commands when independent-network integrations activate.
- Admin access, internal services, signing keys, device credentials and deployment infrastructure.
- Availability, integrity and safe operation of charging infrastructure.

**Safety principle:** Charging is a cyber-physical workflow. Any suspected compromise or contradictory physical/device state must fail safely: do not issue an unauthorized start, do not silently alter meter evidence, and escalate unresolved cases for reconciliation/operations review.

## 2. Threat surfaces and protections

| Area | Typical attack / failure class | Required protections |
|---|---|---|
| Login / OTP | Brute force, OTP guessing, SMS pumping, account enumeration | Expiring hashed OTPs, retry caps, IP/device throttling, generic responses, cooldowns, abuse alerts |
| Customer APIs | Broken object-level authorization (IDOR/BOLA) | Authenticate, check ownership of every station/session/payment/resource, automated cross-user tests |
| CPO multi-tenancy | Cross-company data leaks and privilege escalation | Tenant-aware FKs, RLS, membership and station-assignment checks, least privilege, cross-tenant regression tests |
| Staff/admin | Stolen session, excessive permission, insider change | MFA for privileged accounts, short sessions, approval for critical actions, detailed audit trails |
| Mobile client | Reverse engineering, token theft, tampered requests | Secure OS credential storage, certificate validation, server-side authorization, minimal client secrets |
| Charger connection | Fake charger impersonation | Unique device identity, WSS/TLS, authentication/certificates, credential rotation, onboarding approvals |
| OCPP WebSocket | Message spoofing, replay, oversized/malformed frames | Strict schema validation per version, size/rate limits, message correlation, authenticated device mapping |
| Remote start/stop | Unauthorized charger control | Verified user/resource rights, idempotency, command expiry, per-connector concurrency guard, audit |
| QR/deep links | QR swap, fake charger target, phishing | Opaque tokens, server-side lookup, explicit display of actual operator/station/connector before action |
| Reservations | Slot hoarding, race conditions, double booking | Transactional overlap constraints, booking limits, TTL/grace policies, abuse scoring |
| Metering | Forged readings, duplicate packets, unrealistic deltas | Provenance, monotonic/sequence validation where applicable, anomaly alerts, append-only evidence |
| Pricing | Parameter manipulation, forged discount/tariff | Server-side tariff selection, immutable snapshot, reviewed discount/tax rules |
| UPI/card payments | Fake success callback, webhook replay | Verify provider signatures, deduplicate events, reconcile provider status, transaction idempotency |
| Wallet | Double spending, concurrent debit, balance tamper | Double-entry immutable ledger, row locking, balanced postings, reconciliation and unique idempotency keys |
| Refunds | Unauthorized refund, repeated refund | Scoped approval, capture-limit enforcement, separate refund audit and reconciliation |
| Future partner APIs | Compromised OCPI credentials, forged partner status | At integration time: credential scoping/rotation, TLS, strict partner IDs, schema validation, endpoint allowlists |
| Files/media | Malicious uploads, storage exposure | Type/size validation, malware scanning as needed, private buckets, short-lived signed access |
| Webhooks | Incoming payment replay and future outbound SSRF/data exfiltration | Verify incoming signatures and replay windows; if outbound webhooks are added later, restrict URLs/IP ranges and sign requests |
| Logs/analytics | Credential/PII leakage | Redaction, minimal retention, role-based access, no secrets/raw payment credentials in logs |
| Infrastructure | Exposed DB/Redis, leaked secrets, compromised image | Private networking, firewall, secrets manager, image scan, dependency updates, RBAC, backup encryption |
| Denial of service | API/charger connection flooding | Layered rate limits, connection caps, backpressure, autoscaling and circuit breakers |
| Supply chain | Vulnerable npm dependencies, compromised CI | Lockfiles, dependency/SBOM review, secret scans, signed release provenance where feasible |

## 3. Detailed authentication and access rules

1. Use verified identities for customer login and stronger MFA for operator/admin functions.
2. Store refresh tokens as hashes and rotate them. Provide revocation on logout, password/identity reset and compromise.
3. Limit OTP requests by phone, IP, device fingerprint and risk; use short validity windows and attempt caps.
4. For each route, enforce platform versus organization role scope, station assignment where required, and resource-level ownership. Never trust `userId`, `organizationId`, `stationId`, `sessionId` sent by client.
5. Platform-wide admins and company admins have distinct scopes; do not use a single unrestricted admin permission across all workflows.
6. Prevent insecure direct object references with explicit cross-user, cross-org and cross-role negative tests.
7. Record privileged login, role changes, tariff edits, manual session overrides, refunds and charger configuration changes in audit history.

## 4. OCPP charger trust and physical safety

1. Provision each charger with a unique charge-point identity and individual credential/certificate where supported.
2. Require TLS/WSS and authentication profiles appropriate to verified OCPP version and device capabilities; validate certificates and rotate credentials.
3. Bind the connected charger identity to one registered charging device; a connection cannot claim another device's ID.
4. Validate OCPP messages against protocol-version-specific schemas, correlation IDs, allowed command/state transitions and payload limits.
5. Reject unauthenticated/unauthorized remote start/stop, reset, configuration and firmware requests.
6. Maintain per-charger command state, TTL, deduplication and fencing after reconnect. If the OCPP module is later deployed on multiple gateway instances, add distributed routing and connection-ownership fencing.
7. Do not mark charging as started on a remote-start acceptance alone; require transaction confirmation from charger. Same principle applies to stopping.
8. On disconnect or suspected spoofing, mark connector availability stale/unknown, do not show it as free, and preserve evidence for diagnosis.
9. Apply device capability checks; unsupported reservations/smart charging must not be exposed as working features.
10. If firmware/config changes are implemented later, they require extra operator authorization, validated update artifacts, integrity checks and rollback/recovery; do not expose a raw arbitrary firmware URL action to general users.
11. Validate meter reading units, timestamps and plausible changes; preserve anomalous readings and flag sessions for manual reconciliation.
12. Maintain a safe operations procedure for remote stop, device faults, emergency intervention and incident escalation; do not promise that software can physically enforce safety when hardware is offline.

## 5. Payment and wallet protections

1. Never store card PAN, CVV or UPI PIN; use tokenized payment-method references from PCI-capable providers.
2. Payment success is based on verified provider state and signature, not a client callback, query parameter or screenshots.
3. Deduplicate webhook event IDs; validate timestamp/signature to mitigate replay.
4. Separate authorization, capture, invoice settlement and refund. Reconcile provider IDs and state transitions; add chargeback records when the selected provider workflow requires them.
5. Use idempotency keys for payment creation, capture operations, top-up, session debit and refunds.
6. Apply transaction locks or serializable/appropriately isolated transactions for concurrent wallet debits; never allow negative balance unless documented credit policy permits it.
7. Require balanced accounting postings. Financial adjustments need original reference and compensating entry; never overwrite ledger history.
8. Enforce partial-refund and total-refund caps; support reconciliation against provider payout reports.
9. High-risk admin refunds and tariff overrides should require enhanced authorization or dual approval according to the business risk.
10. Protect financial export endpoints, invoices and bank/settlement details with narrow scopes and audit trails.

## 6. Application, API and data validation

- Validate and normalize all input: UUIDs, phone format, coordinates, radius limits, prices, meter units, date ranges, JSON objects and enum states.
- Use parameterized queries through Prisma or safe SQL bindings; prohibit interpolated client-controlled SQL.
- Encode/escape untrusted content in web consoles and notifications; protect against XSS and unsafe rendered HTML.
- Use CSRF protections where authentication relies on cookies; for token-based APIs verify token audience/scope.
- Restrict CORS to explicitly trusted frontend origins; CORS does not replace authentication.
- Bound pagination and search radius; cap expensive geometry/filter queries.
- Ensure file uploads have allowed MIME/types, size limits, sanitized storage keys and controlled URLs.
- Use request IDs and redacted structured logs; never expose stack traces, secrets or raw SQL errors to users.
- Add circuit breakers/timeouts around payment, maps, SMS and roaming partners.

## 7. Database and infrastructure hardening

1. DB and Redis must not be publicly reachable; use private network and strict firewall rules.
2. Use separate DB roles for migration, API, gateway, worker and read-only analytics with least privilege.
3. Runtime DB role must not be superuser or table owner if RLS isolation is relied upon.
4. Encrypt backups and test restore. Set backup retention and recovery targets based on agreed SLA.
5. Encrypt sensitive stored partner/device credentials or store references to a secure secret manager.
6. All service-to-service authentication uses scoped credentials; rotate keys and revoke compromised instances.
7. Disable unused ports and diagnostic endpoints in production; secure monitoring dashboards.
8. Keep OS, container images, npm packages and database extensions patched; scan dependencies and images in CI.
9. Use infrastructure-as-code and environment-based configuration; don't embed hostnames/secrets in domain code.
10. Restrict production deployment permissions and maintain audit trails for configuration changes.

## 8. Operational detection and incident response

Monitor these signals:

- Spike in OTP requests, login failures, token refresh anomalies or cross-org authorization denials.
- Repeated invalid OCPP frames, charger identity conflicts, excessive reconnects or command timeouts.
- Sudden changes in charger meter values, impossible energy delta, session start/stop mismatch.
- Double booking attempts, reservation hoarding or unusual bulk QR resolution requests.
- Payment intent/capture mismatch, replayed webhooks, duplicate wallet postings or unmatched refunds.
- Large export volume, unauthorized admin actions, partner sync changes and unexpected secret access.
- Unusually high HTTP/WebSocket traffic, queue lag, DB CPU/lock contention and outdated status projections.

Incident procedure: detect → classify → preserve logs/evidence → restrict affected credentials or integrations → protect charging availability and money flows → investigate → restore/reconcile → notify affected parties where required → document root cause and preventative tests.

## 9. Defensive security test checklist

### Authentication and tenant boundaries
- [ ] OTP expiry, attempt caps and request throttling are enforced.
- [ ] Refresh-token rotation/revocation works.
- [ ] Customer A cannot see Customer B's vehicle/session/invoice/payment.
- [ ] CPO A cannot access CPO B's stations, tariffs, staff or sessions; a direct franchise/partner is subject to the same organization boundary.
- [ ] Company admin cannot invoke platform-super-admin action; station-limited staff cannot access unassigned stations.

### Chargers and protocol
- [ ] Unknown or revoked charger credentials are rejected.
- [ ] Duplicate charger identities are handled safely.
- [ ] Invalid/oversized/out-of-order OCPP messages do not corrupt state.
- [ ] Start/stop retries cannot create duplicate active sessions.
- [ ] Device disconnect makes stale connector status visibly unknown.
- [ ] Any future firmware/config operations require elevated authorization and traceability.

### Payments and booking
- [ ] Forged/replayed provider webhook does not mark payment successful.
- [ ] Parallel wallet debits cannot double-spend.
- [ ] Replayed top-up/refund request cannot post twice.
- [ ] Concurrent reservations for same resource/time cannot both confirm.
- [ ] Final invoice is based on trusted meter data and immutable tariff snapshot.
- [ ] Future external partner charging is rejected when an activated integration lacks command capability/authorization.

### Infrastructure and privacy
- [ ] Secrets are absent from repositories, build logs and API responses.
- [ ] Database, Redis and admin diagnostics are private.
- [ ] Backups can be restored with expected data integrity.
- [ ] Audit logs cannot be edited by ordinary app operators.
- [ ] User location and PII are collected only when necessary and are access-controlled.
- [ ] Load/DoS tests cover API and device WebSocket limits.

## 10. Recommended security checkpoints before launch

**Design review:** threat model, secure onboarding of devices and partners, roles, trust boundaries and payment accounting.  
**Build/CI:** lint, typecheck, unit/integration/e2e tests, dependency and secret scans, security-reviewed migrations.  
**Pre-release:** independent API authorization review, penetration testing in an authorized test environment, protocol simulator fault tests, financial concurrency/reconciliation tests and restore drills.  
**Production:** alerting, rotation schedule, incident runbooks, periodic access review and vulnerability remediation deadlines.

## 11. Constraints and external verification

Exact device security profiles, firmware-signing methods, certification needs, payment-provider compliance, privacy/legal obligations and local charging regulations must be verified with hardware vendors, partners, providers and qualified compliance counsel in each launch market before production. Avoid assuming protocol support means every charger supports every optional control.
