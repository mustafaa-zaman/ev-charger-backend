# OCPP protocol validation contract

**Current status:** OCPP-J frame parsing and official, version-specific JSON payload validation are implemented and tested. The WebSocket gateway, charger authentication, message handlers, command routing and physical transaction persistence are not implemented yet. No charger can connect through this code, and customer start/stop remain unavailable.

## Official protocol material

`ocpp/schemas/v16/` contains the 56 unmodified OCPP 1.6 JSON schemas (draft-04). `ocpp/schemas/v201/` contains the 128 unmodified OCPP 2.0.1 JSON schemas (draft-06). See [schema provenance](../ocpp/schemas/NOTICE.md) and the [Open Charge Alliance downloads](https://openchargealliance.org/my-oca/ocpp/). The 2.0.1 Edition 4 package includes the September 2026 errata; implementers must check applicable errata alongside the published schemas.

`src/modules/ocpp/schema-validator.ts` accepts only the three OCPP-J envelope forms: CALL, CALLRESULT and CALLERROR. It rejects malformed frame shapes and validates each CALL request or correlated CALLRESULT response against the schema for the negotiated protocol version and action. OCPP 1.6J and 2.0.1 use separate AJV validators, because their JSON Schema drafts and message semantics differ. Unknown actions and invalid payloads fail explicitly. No raw credentials or payloads appear in validation errors.

The future gateway must reject unknown or unauthorized charger identities before accepting a WebSocket upgrade, negotiate exactly `ocpp1.6` or `ocpp2.0.1`, enforce TLS/WSS through an approved deployment configuration, cap frame size, correlate responses with pending commands, authenticate every reconnect and persist accepted evidence. Charger command acknowledgement must never mark a physical session as started or stopped. Security profile and credential provisioning must be verified against the hardware and [OCA security guidance](https://openchargealliance.org/ocpp-info-whitepapers/ocpp-1-6-security-whitepaper-4th-edition/).

Run `npm run test:ocpp-schema` to check frame and payload rejection and compile every vendored schema. Passing these tests does not establish charger interoperability or OCA certification.
