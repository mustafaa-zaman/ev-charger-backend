# EV Charging Platform — Database Schema

**Status:** Prisma models and reviewed SQL migrations support customer and organization/CPO APIs, OCPP command/transaction evidence, reservations, wallet and provider payments, invoice issuance and operator reads/writes. Isolated database and simulator tests cover these paths; this document does not establish production activation or physical charger certification.
**Database:** PostgreSQL with PostGIS. Prisma is the application ORM; reviewed native SQL is used for PostgreSQL features Prisma cannot express.
**Current scope:** Global customer app, direct multi-organization charging through OCPP, reservations, wallet, provider payments, billing and customer services. External OCPI networks are a future integration stage.

## 1. Notation and global rules

Each table below lists its exact business columns. Unless a table explicitly uses a composite primary key, it also has id UUID PRIMARY KEY and created_at TIMESTAMPTZ NOT NULL DEFAULT now(). Mutable tables additionally have updated_at TIMESTAMPTZ NOT NULL DEFAULT now(); append-only evidence, posted money records and audit/outbox rows do not. FK means a real PostgreSQL foreign key. NULL is explicit; all other columns are NOT NULL. Money uses NUMERIC(20,6) with an ISO 4217 CHAR(3) currency. Energy uses NUMERIC in kWh except raw meter values, whose unit is explicit. Timestamps are UTC TIMESTAMPTZ; local schedules use station IANA timezone.

Use VARCHAR plus CHECK constraints for controlled states. Organization: PENDING/ACTIVE/SUSPENDED/CLOSED; station: DRAFT/ACTIVE/INACTIVE/MAINTENANCE; connector: AVAILABLE/PREPARING/CHARGING/SUSPENDED_EV/SUSPENDED_EVSE/FINISHING/RESERVED/UNAVAILABLE/FAULTED/UNKNOWN; device connection: CONNECTED/DISCONNECTED/UNKNOWN. All other status columns require explicit CHECK vocabularies in reviewed migrations before use; they are not free-text inputs. Add CHECKs for nonnegative monetary amounts, sensible power/energy, latitude [-90,90], longitude [-180,180], valid date ranges and uppercase ISO codes. Validate actual country/currency/timezone codes in the application using maintained standards data; do not create geography lookup tables. Phone numbers are normalized international E.164 values. Current user coordinates are request input, not permanent profile data.

Tenant-owned hierarchy uses composite alternate keys and FKs specified in section 7. All organization-scoped reads/writes require membership or explicit platform permission and RLS. The runtime DB role must not own tables or bypass RLS. Global customer records use user ownership rather than organization ownership. Deletion/retention: do not hard-delete sessions, meter evidence, financial postings, issued invoices, audit records or raw charger events during ordinary workflows.

RLS context is set only by trusted server code inside the same Prisma interactive transaction as every scoped query. The caller must first verify the authenticated user; the helper checks active organization membership when organization scope is requested. Platform Admin API transactions check an active, explicit system `SUPER_ADMIN` platform role and lock the identity/assignment rows before running platform queries. Organization ownership does not grant platform context. Role permission and station assignment remain action-specific checks. Set all three transaction-local values (`app.user_id`, `app.organization_id`, `app.is_platform_admin`) on the transaction client, including empty/false defaults, and use only that transaction client until commit. Rollback/commit clears context before the pooled connection is reused. Custom PostgreSQL settings can be set by a role that can execute arbitrary SQL, so RLS is defense in depth against application mistakes, not a boundary against SQL injection or a compromised runtime credential. Never expose arbitrary raw SQL to clients. The customer discovery migration restricts anonymous SELECT to public ACTIVE stations of ACTIVE organizations that allow public listing, including their public hardware/content and valid tariff children. A boolean security-definer eligibility function checks organization state without granting access to organization rows. Vehicles and favorites have user-owned RLS policies. Private/inactive stations and organization rows still require their own tenant scope. Global account-closure audit inserts/reads are restricted to the authenticated user's exact closure record. Platform-only SELECT policies allow finance oversight, review moderation and support reads without granting raw credential access.

## 2. Identity and access

### users
first_name VARCHAR(100); last_name VARCHAR(100) NULL; email CITEXT NULL; phone_e164 VARCHAR(20) NULL; profile_image_url TEXT NULL; status VARCHAR(20); email_verified_at TIMESTAMPTZ NULL; phone_verified_at TIMESTAMPTZ NULL; preferred_language VARCHAR(10) DEFAULT 'en'. Partial UNIQUE(email) and UNIQUE(phone_e164) where non-null; CHECK at least one login contact. A user may be a customer and staff member.

### auth_identities
user_id UUID FK users; provider VARCHAR(30); provider_subject VARCHAR(255); provider_email CITEXT NULL; verified_at TIMESTAMPTZ NULL. UNIQUE(provider, provider_subject). Use for phone/email OTP or enabled external identity providers.

### otp_challenges
user_id UUID FK users NULL; destination VARCHAR(255); purpose VARCHAR(30); otp_hash VARCHAR(255); expires_at TIMESTAMPTZ; verified_at TIMESTAMPTZ NULL; attempts SMALLINT DEFAULT 0; max_attempts SMALLINT; request_ip INET NULL. CHECK attempts >= 0 and max_attempts > 0. INDEX(destination,purpose,created_at), INDEX(expires_at). Never store plaintext OTP.

### user_sessions
user_id UUID FK users; refresh_token_hash VARCHAR(255); device_id VARCHAR(255) NULL; device_name VARCHAR(150) NULL; platform VARCHAR(30) NULL; ip_address INET NULL; user_agent TEXT NULL; expires_at TIMESTAMPTZ; revoked_at TIMESTAMPTZ NULL; last_used_at TIMESTAMPTZ NULL. INDEX(user_id,expires_at). Rotate and revoke refresh-token families.

### organizations
name VARCHAR(200); slug VARCHAR(220); legal_name VARCHAR(255) NULL; registration_number VARCHAR(100) NULL; tax_number VARCHAR(100) NULL; country_code CHAR(2); default_currency CHAR(3); default_timezone VARCHAR(60); support_email CITEXT NULL; support_phone_e164 VARCHAR(20) NULL; logo_url TEXT NULL; status VARCHAR(20). UNIQUE(slug); partial UNIQUE(country_code,registration_number) where registration_number is not null. Direct partners, franchises and independent charging companies all use this table. No parent hierarchy. The platform commission rate is in organization_settings.

### organization_settings
organization_id UUID FK organizations UNIQUE; public_station_listing BOOLEAN DEFAULT true; reservation_enabled BOOLEAN DEFAULT false; wallet_enabled BOOLEAN DEFAULT false; default_tax_inclusive BOOLEAN DEFAULT false; billing_settings JSONB DEFAULT '{}'; notification_settings JSONB DEFAULT '{}'; branding_settings JSONB DEFAULT '{}'. Additive migration `20261203010000_platform_settings_inheritance` adds nullable `default_tariff_id`, `charging_rate_per_kwh`, `deferred_billing_enabled`, `reservation_enabled_override`, `reservation_required_override`, `reservation_fee_override`, `cancellation_fee_override`, `tax_rate_override`, `tax_inclusive_override`. `default_tariff_id` has a composite `(default_tariff_id,organization_id)` FK to `tariffs(id,organization_id)` and a partial index. Monetary values and configured rates have nonnegative checks. NULL means inherit; explicit zero and false remain overrides. Migration `20261230010000_organization_commission_payouts` adds nullable `commission_rate_percent NUMERIC(7,4)` CHECK 0 to 100: NULL is not configured (it does not inherit) and 0 is a configured zero rate. A trigger allows changes only in platform context, because organization owners can write other columns of this table. Existing `reservation_enabled` values are copied once into `reservation_enabled_override` for compatibility; reset to NULL opts into inheritance. Organization settings never override physical charger capability.

### platform_settings
One nullable default record per uppercase ISO country and currency pair, with unique `(country_code,currency)`. Fields: `charging_rate_per_kwh`, `deferred_billing_enabled`, `reservation_enabled`, `reservation_required`, `slot_minutes`, `max_duration_minutes`, `max_advance_days`, `grace_period_minutes`, `cancellation_cutoff_minutes`, `no_show_behavior`, `no_show_fee`, `reservation_fee`, `cancellation_fee`, `tax_rate`, `tax_inclusive`, plus timestamps. SQL checks constrain rate, fee, duration and tax ranges. No default rows are seeded. Only explicit platform SUPER_ADMIN context may read or write this table under RLS; customer-facing effective prices are read through validated server transactions and never expose unrelated organization configuration. Existing rows stay intact. A missing applicable rate rejects new charging. This migration must be reviewed and applied by the privileged migration role before the application release; grant the application role table privileges through the existing post-migration grant procedure. Do not execute on production without owner approval. New charging and reservation pricing resolves effective tax rate and inclusive setting from organization overrides and platform defaults; an explicit 0% override remains valid. Session tariff and reservation policy snapshots preserve their historical tax treatment when settings change; legacy reservations without a tax snapshot retain zero-tax pricing. Finalized invoices remain unchanged.

### roles
organization_id UUID FK organizations NULL; key VARCHAR(100); name VARCHAR(100); scope VARCHAR(20) CHECK IN ('PLATFORM','ORGANIZATION'); description TEXT NULL; is_system BOOLEAN DEFAULT false. CHECK(scope='PLATFORM' iff organization_id IS NULL). UNIQUE(id,scope), UNIQUE(id,organization_id), partial UNIQUE(key) WHERE scope='PLATFORM', partial UNIQUE(organization_id,key) WHERE scope='ORGANIZATION'.

### permissions
key VARCHAR(150) UNIQUE; description TEXT NULL.

### role_permissions
role_id UUID FK roles; permission_id UUID FK permissions. PRIMARY KEY(role_id,permission_id); no id/timestamps. Permission keys are explicitly scoped for platform or organization use.

### user_platform_roles
user_id UUID FK users; role_id UUID; role_scope VARCHAR(20) DEFAULT 'PLATFORM' CHECK(role_scope='PLATFORM'); FK(role_id,role_scope) -> roles(id,scope). PRIMARY KEY(user_id,role_id); created_at TIMESTAMPTZ DEFAULT now(). Platform role grants are audited. This is separate from organization membership.

### organization_members
organization_id UUID FK organizations; user_id UUID FK users; role_id UUID; status VARCHAR(20); access_scope VARCHAR(20) CHECK IN ('ALL_STATIONS','ASSIGNED_STATIONS'); invited_by_user_id UUID FK users NULL; joined_at TIMESTAMPTZ NULL; FK(role_id,organization_id) -> roles(id,organization_id). UNIQUE(organization_id,user_id), UNIQUE(id,organization_id), INDEX(user_id,status). Only organization-scoped roles are reachable through this FK.

### station_staff_assignments
organization_id UUID; station_id UUID; organization_member_id UUID; FK(station_id,organization_id) -> stations(id,organization_id); FK(organization_member_id,organization_id) -> organization_members(id,organization_id). UNIQUE(organization_member_id,station_id). Assignment restricts station-limited staff; action still requires role permission. Organization-wide staff need no assignment row.

### organization_invitations
organization_id UUID FK organizations; email CITEXT NULL; phone_e164 VARCHAR(20) NULL; role_id UUID; token_hash VARCHAR(255); invited_by_user_id UUID FK users; expires_at TIMESTAMPTZ; accepted_at TIMESTAMPTZ NULL; revoked_at TIMESTAMPTZ NULL; FK(role_id,organization_id) -> roles(id,organization_id); CHECK exactly one of email/phone_e164 is present.
Retained because inviting organization employees is an explicit product requirement. Membership rows alone cannot safely represent an invitation to someone without a user account; tokens, expiry and revocation belong here.

## 3. Vehicles, stations and hardware

### vehicles
user_id UUID FK users; brand VARCHAR(120); model VARCHAR(150); model_year SMALLINT NULL; registration_number VARCHAR(30) NULL; nickname VARCHAR(100) NULL; battery_capacity_kwh NUMERIC(10,3) NULL; vehicle_image_url TEXT NULL; is_default BOOLEAN DEFAULT false; status VARCHAR(20) DEFAULT 'ACTIVE'. INDEX(user_id,status); UNIQUE(id,user_id); partial UNIQUE(user_id) WHERE is_default AND status='ACTIVE'. Connector compatibility is advisory, never a guarantee of charging power.

### vehicle_connectors
vehicle_id UUID FK vehicles; connector_standard VARCHAR(40); charging_type VARCHAR(10) CHECK IN ('AC','DC'). PRIMARY KEY(vehicle_id,connector_standard,charging_type); no id/timestamps. Allows multiple supported standards without a manufacturer catalog.

### stations
organization_id UUID FK organizations; name VARCHAR(200); slug VARCHAR(220); description TEXT NULL; address_line_1 VARCHAR(255); address_line_2 VARCHAR(255) NULL; landmark VARCHAR(255) NULL; city VARCHAR(120); state VARCHAR(120) NULL; state_code VARCHAR(30) NULL; country_code CHAR(2); postal_code VARCHAR(30) NULL; latitude DOUBLE PRECISION; longitude DOUBLE PRECISION; location GEOGRAPHY(POINT,4326); timezone VARCHAR(60); is_public BOOLEAN DEFAULT true; status VARCHAR(20); opening_type VARCHAR(20) CHECK IN ('24_HOURS','SCHEDULED','APPOINTMENT'); support_phone_e164 VARCHAR(20) NULL; support_email CITEXT NULL. UNIQUE(organization_id,slug), UNIQUE(id,organization_id), GiST INDEX(location), INDEX(organization_id,status), INDEX(country_code,status). CHECK coordinate ranges. Generate location from latitude/longitude in the database (stored generated column where supported) or enforce equality with a trigger; one write path is mandatory.

### station_operating_hours
station_id UUID FK stations; day_of_week SMALLINT CHECK BETWEEN 1 AND 7; opens_at TIME NULL; closes_at TIME NULL; is_closed BOOLEAN DEFAULT false; valid_from DATE NULL; valid_until DATE NULL. CHECK valid range and coherent open/closed fields. INDEX(station_id,day_of_week). Define overnight and overlapping schedule behavior in pricing/availability rules.

### station_closures
station_id UUID FK stations; starts_at TIMESTAMPTZ; ends_at TIMESTAMPTZ; reason VARCHAR(255) NULL; created_by_user_id UUID FK users NULL. CHECK ends_at>starts_at; INDEX(station_id,starts_at,ends_at).

### amenities
key VARCHAR(80) UNIQUE; name VARCHAR(120); icon_key VARCHAR(80) NULL.

### station_amenities
station_id UUID FK stations; amenity_id UUID FK amenities; description VARCHAR(255) NULL. PRIMARY KEY(station_id,amenity_id); no id/timestamps.

### station_media
station_id UUID FK stations; media_url TEXT; media_type VARCHAR(20); caption VARCHAR(255) NULL; sort_order INTEGER DEFAULT 0. INDEX(station_id,sort_order).

### charging_devices
organization_id UUID; station_id UUID; manufacturer VARCHAR(120) NULL; model VARCHAR(120) NULL; serial_number VARCHAR(150) NULL; firmware_version VARCHAR(100) NULL; protocol VARCHAR(20) DEFAULT 'OCPP'; protocol_version VARCHAR(20) CHECK IN ('1.6J','2.0.1'); charge_point_identity VARCHAR(255); connection_status VARCHAR(20) CHECK IN ('CONNECTED','DISCONNECTED','UNKNOWN'); last_connected_at TIMESTAMPTZ NULL; last_heartbeat_at TIMESTAMPTZ NULL; security_profile SMALLINT NULL; capabilities JSONB DEFAULT '{}'; vendor_configuration JSONB DEFAULT '{}'; commissioned_at TIMESTAMPTZ NULL. FK(station_id,organization_id) -> stations(id,organization_id); UNIQUE(charge_point_identity), UNIQUE(id,station_id,organization_id), UNIQUE(id,organization_id), partial UNIQUE(organization_id,serial_number) where non-null; INDEX(station_id,connection_status). Connection status is a projection, not a multi-instance WebSocket route.

### evses
organization_id UUID; station_id UUID; charging_device_id UUID; evse_uid VARCHAR(100); evse_numeric_id INTEGER NULL; status VARCHAR(30); physical_reference VARCHAR(100) NULL. FK(charging_device_id,station_id,organization_id) -> charging_devices(id,station_id,organization_id); UNIQUE(charging_device_id,evse_uid), UNIQUE(id,charging_device_id,station_id,organization_id), UNIQUE(id,station_id,organization_id), UNIQUE(id,organization_id). For OCPP 1.6J, map each independently reservable charging port to one internal EVSE.

### connectors
organization_id UUID; station_id UUID; charging_device_id UUID; evse_id UUID; connector_number INTEGER; connector_standard VARCHAR(40); connector_format VARCHAR(30) NULL; power_type VARCHAR(20) CHECK IN ('AC_1_PHASE','AC_3_PHASE','DC'); max_voltage_v NUMERIC(12,4) NULL; max_amperage_a NUMERIC(12,4) NULL; max_power_kw NUMERIC(12,4) NULL; current_status VARCHAR(30); last_status_at TIMESTAMPTZ NULL. FK(evse_id,charging_device_id,station_id,organization_id) -> evses(id,charging_device_id,station_id,organization_id); UNIQUE(evse_id,connector_number), UNIQUE(id,evse_id,charging_device_id,station_id,organization_id), UNIQUE(id,evse_id,charging_device_id), UNIQUE(id,organization_id); INDEX(station_id,current_status). Redundant ancestor IDs are retained only to make critical hierarchy FKs enforceable.

### connector_status_history
organization_id UUID; connector_id UUID FK connectors; status VARCHAR(30); error_code VARCHAR(100) NULL; info TEXT NULL; source VARCHAR(30); recorded_at TIMESTAMPTZ. INDEX(connector_id,recorded_at DESC). Append-only; leave unpartitioned initially.

### charger_capabilities
charging_device_id UUID FK charging_devices; capability_key VARCHAR(100); is_supported BOOLEAN; configuration JSONB DEFAULT '{}'; verified_at TIMESTAMPTZ NULL. UNIQUE(charging_device_id,capability_key). Device-specific reservation and remote-control support must be checked before advertising an action.

## 4. Authorization, tariffs and charging

### qr_codes
organization_id UUID; station_id UUID; evse_id UUID NULL; connector_id UUID NULL; public_code_hash VARCHAR(255) UNIQUE; status VARCHAR(20); issued_at TIMESTAMPTZ; revoked_at TIMESTAMPTZ NULL. FK(station_id,organization_id) -> stations(id,organization_id); FK(evse_id,station_id,organization_id) -> evses(id,station_id,organization_id) when present; FK(connector_id,evse_id) -> connectors(id,evse_id) when present; CHECK connector_id IS NULL OR evse_id IS NOT NULL. QR content is an opaque lookup or signed link, never a credential.

### charging_tokens
user_id UUID FK users; token_uid_hash VARCHAR(255) UNIQUE; token_type VARCHAR(20) CHECK IN ('APP','RFID','OTHER'); issuer_organization_id UUID FK organizations NULL; status VARCHAR(20); valid_from TIMESTAMPTZ NULL; valid_until TIMESTAMPTZ NULL; last_used_at TIMESTAMPTZ NULL. UNIQUE(id,user_id). RFID card issuance/inventory is deferred.

### charging_authorizations
user_id UUID FK users; charging_token_id UUID FK charging_tokens NULL; organization_id UUID; station_id UUID; charging_device_id UUID; evse_id UUID; connector_id UUID; vehicle_id UUID FK vehicles NULL; authorization_method VARCHAR(30); status VARCHAR(20); reason_code VARCHAR(100) NULL; authorized_at TIMESTAMPTZ NULL; expires_at TIMESTAMPTZ. FK(connector_id,evse_id,charging_device_id,station_id,organization_id) -> connectors(id,evse_id,charging_device_id,station_id,organization_id); FK(vehicle_id,user_id) -> vehicles(id,user_id) when vehicle_id is present; FK(charging_token_id,user_id) -> charging_tokens(id,user_id) when token is present; UNIQUE(id,user_id,station_id,evse_id,connector_id,organization_id); INDEX(user_id,created_at DESC).

### tariffs
organization_id UUID FK organizations; name VARCHAR(150); description TEXT NULL; currency CHAR(3); tariff_type VARCHAR(30); is_public BOOLEAN DEFAULT true; valid_from TIMESTAMPTZ NULL; valid_to TIMESTAMPTZ NULL; status VARCHAR(20). UNIQUE(id,organization_id); INDEX(organization_id,status,valid_from,valid_to); CHECK valid_to>valid_from when present.

### tariff_elements
tariff_id UUID FK tariffs; sequence INTEGER; restrictions JSONB DEFAULT '{}'. UNIQUE(tariff_id,sequence). Only documented restriction keys are accepted.

### tariff_price_components
tariff_element_id UUID FK tariff_elements; component_type VARCHAR(20) CHECK IN ('ENERGY','TIME','FLAT','PARKING'); price_per_unit NUMERIC(20,6); step_size INTEGER DEFAULT 1; tax_rate NUMERIC(7,4) NULL; unit VARCHAR(20). CHECK price_per_unit>=0 AND step_size>0; unit must match component type.

### tariff_assignments
organization_id UUID; tariff_id UUID; station_id UUID NULL; evse_id UUID NULL; connector_id UUID NULL; priority SMALLINT DEFAULT 100; valid_from TIMESTAMPTZ NULL; valid_to TIMESTAMPTZ NULL. FK(tariff_id,organization_id) -> tariffs(id,organization_id); FK(station_id,organization_id) -> stations(id,organization_id), FK(evse_id,organization_id) -> evses(id,organization_id), FK(connector_id,organization_id) -> connectors(id,organization_id), each applying when its target is present; CHECK num_nonnulls(station_id,evse_id,connector_id)=1. The Admin API writes only the chosen target column and checks its parent station separately. Use three target-specific exclusion constraints on (target ID, priority, tstzrange effective period) for overlapping active assignments; concurrent writes must select one applicable tariff deterministically. Effective price precedence is connector, EVSE, station, organization default tariff, organization rate override, applicable country/currency platform rate. Existing session snapshots do not change when defaults change.

### tax_rules
organization_id UUID FK organizations; country_code CHAR(2); region_code VARCHAR(30) NULL; name VARCHAR(120); tax_code VARCHAR(50) NULL; rate NUMERIC(7,4); inclusive BOOLEAN DEFAULT false; valid_from TIMESTAMPTZ NULL; valid_to TIMESTAMPTZ NULL. CHECK rate>=0 and valid range. Local legal tax treatment remains a business/compliance decision.

### charging_sessions
organization_id UUID; user_id UUID FK users; vehicle_id UUID FK vehicles NULL; station_id UUID; charging_device_id UUID; evse_id UUID; connector_id UUID; charging_token_id UUID FK charging_tokens NULL; reservation_id UUID FK reservations NULL; authorization_id UUID FK charging_authorizations NULL; protocol_transaction_id VARCHAR(150) NULL; status VARCHAR(25) CHECK IN ('PENDING','START_REQUESTED','CHARGING','STOP_REQUESTED','COMPLETED','FAILED','CANCELLED'); start_source VARCHAR(30); started_at TIMESTAMPTZ NULL; stopped_at TIMESTAMPTZ NULL; start_meter_wh NUMERIC(20,6) NULL; end_meter_wh NUMERIC(20,6) NULL; energy_kwh NUMERIC(20,6) NULL; duration_seconds BIGINT NULL; failure_code VARCHAR(100) NULL; failure_reason TEXT NULL; completed_at TIMESTAMPTZ NULL. FK(connector_id,evse_id,charging_device_id,station_id,organization_id) -> connectors(id,evse_id,charging_device_id,station_id,organization_id); FK(vehicle_id,user_id) -> vehicles(id,user_id) when present; FK(charging_token_id,user_id) -> charging_tokens(id,user_id) when present; FK(authorization_id,user_id,station_id,evse_id,connector_id,organization_id) -> charging_authorizations(id,user_id,station_id,evse_id,connector_id,organization_id) when present; FK(reservation_id,user_id,station_id,evse_id,organization_id) -> reservations(id,user_id,station_id,evse_id,organization_id) when present; UNIQUE(id,organization_id), UNIQUE(id,user_id,organization_id), UNIQUE(id,user_id), UNIQUE(id,station_id,organization_id), UNIQUE(id,user_id,station_id,evse_id,connector_id,organization_id), UNIQUE(id,user_id,station_id), partial UNIQUE(charging_device_id,protocol_transaction_id) where transaction ID exists; partial UNIQUE(reservation_id) WHERE reservation_id IS NOT NULL, partial UNIQUE(evse_id) WHERE status IN ('PENDING','START_REQUESTED','CHARGING','STOP_REQUESTED'); INDEX(user_id,created_at DESC), INDEX(organization_id,created_at DESC), INDEX(station_id,created_at DESC). Billing/payment statuses and amounts live in invoices, settlements and payments; physical completion remains COMPLETED after payment failure.

### session_tariff_snapshots
organization_id UUID FK organizations; charging_session_id UUID FK charging_sessions UNIQUE; tariff_id UUID FK tariffs NULL; currency CHAR(3); snapshot JSONB; calculated_at TIMESTAMPTZ. FK(charging_session_id,organization_id) -> charging_sessions(id,organization_id); FK(tariff_id,organization_id) -> tariffs(id,organization_id) when present. Immutable applied tariff, tax and rounding terms. Captured at the documented authorization/start point.

### meter_values
organization_id UUID; charging_session_id UUID; charging_device_id UUID; station_id UUID; evse_id UUID; connector_id UUID; measured_at TIMESTAMPTZ; measurand VARCHAR(80); value NUMERIC(24,8); unit VARCHAR(20); context VARCHAR(50) NULL; phase VARCHAR(20) NULL; source_protocol VARCHAR(20); source_message_key VARCHAR(255) NULL; raw_event_id UUID FK charger_events NULL. FK(charging_session_id,organization_id) -> charging_sessions(id,organization_id); FK(raw_event_id,organization_id) -> charger_events(id,organization_id) when present; FK(connector_id,evse_id,charging_device_id,station_id,organization_id) -> connectors(id,evse_id,charging_device_id,station_id,organization_id); partial UNIQUE(charging_device_id,source_message_key,measurand,phase,measured_at) NULLS NOT DISTINCT where source_message_key exists (PostgreSQL 15+); INDEX(charging_session_id,measured_at), INDEX(charging_device_id,measured_at DESC). Append-only and unpartitioned initially. Validate units, monotonic energy where applicable, duplicate evidence and delayed/out-of-order readings before billing.

### charging_session_events
organization_id UUID; charging_session_id UUID; event_type VARCHAR(80); previous_status VARCHAR(25) NULL; new_status VARCHAR(25) NULL; event_data JSONB DEFAULT '{}'; occurred_at TIMESTAMPTZ; source VARCHAR(30). FK(charging_session_id,organization_id) -> charging_sessions(id,organization_id); INDEX(charging_session_id,occurred_at). Append-only.

### charging_session_adjustments
charging_session_id UUID FK charging_sessions; adjustment_type VARCHAR(30); amount NUMERIC(20,6); currency CHAR(3); reason TEXT; approved_by_user_id UUID FK users NULL. An adjustment is not a rewrite of meter evidence, issued invoice or posted ledger.

### charger_credentials
charging_device_id UUID FK charging_devices; credential_type VARCHAR(30); secret_reference TEXT; certificate_fingerprint VARCHAR(255) NULL; valid_from TIMESTAMPTZ NULL; valid_until TIMESTAMPTZ NULL; rotated_at TIMESTAMPTZ NULL; revoked_at TIMESTAMPTZ NULL. For `BASIC_AUTH`, `secret_reference` stores a versioned, salted `scrypt:v1:` password hash. Other credential types and certificate fields retain their existing meaning. No plaintext device password or application environment reference is stored. Existing indexes, foreign keys, RLS and table structure remain unchanged.

### charger_commands
organization_id UUID; charging_device_id UUID; charging_session_id UUID NULL; command_type VARCHAR(80); protocol_version VARCHAR(20); command_payload JSONB; status VARCHAR(20); idempotency_key VARCHAR(150); requested_by_user_id UUID FK users NULL; requested_at TIMESTAMPTZ; sent_at TIMESTAMPTZ NULL; acknowledged_at TIMESTAMPTZ NULL; completed_at TIMESTAMPTZ NULL; error_code VARCHAR(100) NULL; error_message TEXT NULL; expires_at TIMESTAMPTZ NULL. FK(charging_device_id,organization_id) -> charging_devices(id,organization_id); FK(charging_session_id,organization_id) -> charging_sessions(id,organization_id) when present; UNIQUE(charging_device_id,idempotency_key). Protocol acceptance is not physical start/stop confirmation.

### charger_events
organization_id UUID; charging_device_id UUID; protocol_version VARCHAR(20); action VARCHAR(100); message_id VARCHAR(150) NULL; direction VARCHAR(10) CHECK IN ('INBOUND','OUTBOUND'); payload JSONB; received_at TIMESTAMPTZ; processed_at TIMESTAMPTZ NULL; processing_status VARCHAR(20); error TEXT NULL. FK(charging_device_id,organization_id) -> charging_devices(id,organization_id); UNIQUE(id,organization_id); INDEX(charging_device_id,received_at DESC); deduplicate only where protocol message semantics provide a stable key. Append-only, bounded retention, unpartitioned initially.

## 5. Reservations and finance

### reservation_policies
organization_id UUID FK organizations; enabled BOOLEAN DEFAULT false; max_duration_minutes INTEGER; max_advance_days INTEGER; grace_period_minutes INTEGER DEFAULT 0; cancellation_cutoff_minutes INTEGER DEFAULT 0; no_show_behavior VARCHAR(30); reservation_fee NUMERIC(20,6) DEFAULT 0; currency CHAR(3); status VARCHAR(20). UNIQUE(organization_id); CHECK nonnegative limits and fees. This one operator policy is combined with charger capability.

### reservations
organization_id UUID; user_id UUID FK users; vehicle_id UUID FK vehicles NULL; station_id UUID; charging_device_id UUID; evse_id UUID; connector_id UUID NULL; reservation_code VARCHAR(40) UNIQUE; status VARCHAR(20) CHECK IN ('PENDING','CONFIRMED','ACTIVE','COMPLETED','CANCELLED','EXPIRED','NO_SHOW'); starts_at TIMESTAMPTZ; ends_at TIMESTAMPTZ; policy_snapshot JSONB; reservation_fee NUMERIC(20,6) DEFAULT 0; currency CHAR(3); cancelled_at TIMESTAMPTZ NULL; cancellation_reason TEXT NULL. FK(evse_id,charging_device_id,station_id,organization_id) -> evses(id,charging_device_id,station_id,organization_id); FK(connector_id,evse_id,charging_device_id,station_id,organization_id) -> connectors(id,evse_id,charging_device_id,station_id,organization_id) when present; FK(vehicle_id,user_id) -> vehicles(id,user_id) when present; UNIQUE(id,user_id,station_id,evse_id,organization_id), UNIQUE(id,user_id,organization_id), UNIQUE(id,user_id). CHECK ends_at>starts_at. EXCLUDE USING gist (evse_id WITH =, tstzrange(starts_at,ends_at,'[)') WITH &&) WHERE status IN ('CONFIRMED','ACTIVE') after enabling btree_gist. Reserve at EVSE level to prevent simultaneous bookings of connectors sharing one EVSE. Confirm only after required charger acknowledgement.

### reservation_events
reservation_id UUID FK reservations; event_type VARCHAR(50); previous_status VARCHAR(20) NULL; new_status VARCHAR(20) NULL; event_data JSONB DEFAULT '{}'; occurred_at TIMESTAMPTZ. INDEX(reservation_id,occurred_at). Append-only.

### payment_methods
user_id UUID FK users; provider VARCHAR(40); provider_method_id VARCHAR(255); method_type VARCHAR(20) CHECK IN ('UPI','CARD','NETBANKING','OTHER'); display_label VARCHAR(100) NULL; last_four VARCHAR(4) NULL; is_default BOOLEAN DEFAULT false; status VARCHAR(20). UNIQUE(provider,provider_method_id), UNIQUE(id,user_id). Do not store raw card data or UPI PIN.

### payment_intents
user_id UUID FK users; organization_id UUID FK organizations NULL; purpose VARCHAR(30) CHECK IN ('CHARGING','WALLET_TOPUP','RESERVATION'); charging_session_id UUID FK charging_sessions NULL; reservation_id UUID FK reservations NULL; wallet_id UUID FK wallets NULL; amount NUMERIC(20,6); currency CHAR(3); status VARCHAR(25); idempotency_key VARCHAR(150); expires_at TIMESTAMPTZ NULL. CHECK exactly one typed business reference is populated and it matches purpose; FK(charging_session_id,user_id,organization_id) -> charging_sessions(id,user_id,organization_id) for CHARGING; FK(reservation_id,user_id,organization_id) -> reservations(id,user_id,organization_id) for RESERVATION; FK(wallet_id,user_id,currency) -> wallets(id,user_id,currency) for WALLET_TOPUP; CHECK organization_id IS NULL iff purpose='WALLET_TOPUP'; UNIQUE(user_id,idempotency_key), UNIQUE(id,user_id,currency). No polymorphic unprotected UUID.

### payments
payment_intent_id UUID FK payment_intents; user_id UUID FK users; payment_method_id UUID FK payment_methods NULL; provider VARCHAR(40); provider_payment_id VARCHAR(255) NULL; provider_order_id VARCHAR(255) NULL; amount_authorized NUMERIC(20,6) NULL; amount_captured NUMERIC(20,6) DEFAULT 0; currency CHAR(3); status VARCHAR(25) CHECK IN ('PENDING','REQUIRES_ACTION','AUTHORIZED','CAPTURED','FAILED','PARTIALLY_REFUNDED','REFUNDED'); authorized_at TIMESTAMPTZ NULL; captured_at TIMESTAMPTZ NULL; failure_code VARCHAR(100) NULL; failure_message TEXT NULL. Partial UNIQUE(provider,provider_payment_id) where non-null; INDEX(payment_intent_id,status). UNIQUE(id,user_id,currency); FK(payment_intent_id,user_id,currency) -> payment_intents(id,user_id,currency); FK(payment_method_id,user_id) -> payment_methods(id,user_id) when present. Each row is a provider attempt, not a wallet debit. SQL triggers serialize attempts on the parent intent, cap their cumulative captured amount at the intent amount, and reject lowering an intent below captures.

### refunds
payment_id UUID FK payments; provider VARCHAR(40); provider_refund_id VARCHAR(255) NULL; amount NUMERIC(20,6); currency CHAR(3); status VARCHAR(20); reason TEXT NULL; processed_at TIMESTAMPTZ NULL; idempotency_key VARCHAR(150). UNIQUE(payment_id,idempotency_key); partial UNIQUE(provider,provider_refund_id) where provider_refund_id is non-null. Processing and successful refunds reserve captured funds under a payment row lock; the sum of reservations, invoice allocations and posted wallet top-ups cannot exceed captured amount. A processing refund's source and amount cannot change; a successful refund's state is immutable. Provider results still require reconciliation.

### payment_webhook_events
provider VARCHAR(40); provider_event_id VARCHAR(255); event_type VARCHAR(100); payload JSONB; signature_verified BOOLEAN; processing_status VARCHAR(20); received_at TIMESTAMPTZ; processed_at TIMESTAMPTZ NULL. UNIQUE(provider,provider_event_id). Verify before financial effects; preserve bounded evidence and redact secrets.

### wallets
user_id UUID FK users; currency CHAR(3); status VARCHAR(20); balance_cached NUMERIC(20,6) DEFAULT 0; version BIGINT DEFAULT 0. UNIQUE(user_id,currency), UNIQUE(id,user_id,currency); CHECK balance_cached>=0. Cached balance is a transactionally maintained projection of posted wallet/ledger movements.

### wallet_transactions
wallet_id UUID; user_id UUID; currency CHAR(3); transaction_type VARCHAR(30); direction VARCHAR(10) CHECK IN ('CREDIT','DEBIT'); amount NUMERIC(20,6); charging_session_id UUID FK charging_sessions NULL; reservation_id UUID FK reservations NULL; topup_payment_id UUID FK payments NULL; refund_payment_id UUID FK payments NULL; reverses_transaction_id UUID FK wallet_transactions NULL; idempotency_key VARCHAR(150); status VARCHAR(20); description TEXT NULL; posted_at TIMESTAMPTZ NULL. FK(wallet_id,user_id,currency) -> wallets(id,user_id,currency); CHECK num_nonnulls(charging_session_id,reservation_id,topup_payment_id,refund_payment_id,reverses_transaction_id)=1 for posted movements; FK(reverses_transaction_id,wallet_id) -> wallet_transactions(id,wallet_id) when present; FK(charging_session_id,user_id) -> charging_sessions(id,user_id) when present; FK(reservation_id,user_id) -> reservations(id,user_id) when present; UNIQUE(wallet_id,idempotency_key), INDEX(wallet_id,created_at DESC). UNIQUE(id,user_id,currency), UNIQUE(id,wallet_id); FK(topup_payment_id,user_id,currency) -> payments(id,user_id,currency) when present; FK(refund_payment_id,user_id,currency) -> payments(id,user_id,currency) when present. Posted rows are immutable; reversals are new rows. Debit under wallet row lock with checked nonnegative balance. A posted top-up requires a matching captured wallet-top-up payment and can post only once per payment. A posted reversal fully offsets one posted movement, cannot repeat, and cannot reverse a settled wallet debit before linked invoice credit accounting exists. `refund_payment_id` posting fails closed until its funding workflow is defined. Cached balance must equal posted movements at commit.

### financial_ledger_entries
transaction_group_id UUID; account_code VARCHAR(80); organization_id UUID FK organizations NULL; user_id UUID FK users NULL; wallet_transaction_id UUID FK wallet_transactions NULL; payment_id UUID FK payments NULL; debit_amount NUMERIC(20,6) DEFAULT 0; credit_amount NUMERIC(20,6) DEFAULT 0; currency CHAR(3); posted_at TIMESTAMPTZ. CHECK exactly one of debit/credit is positive; CHECK at least one source reference. INDEX(transaction_group_id,currency), INDEX(wallet_transaction_id). Append-only. A deferred constraint trigger with a transaction-group lock must ensure each group balances per currency at commit; reversal uses a new balanced group.

### invoices
organization_id UUID FK organizations; user_id UUID FK users; charging_session_id UUID FK charging_sessions NULL; reservation_id UUID FK reservations NULL; invoice_number VARCHAR(60); currency CHAR(3); subtotal NUMERIC(20,6); tax_total NUMERIC(20,6); discount_total NUMERIC(20,6) DEFAULT 0; grand_total NUMERIC(20,6); status VARCHAR(20) CHECK IN ('DRAFT','ISSUED','PAID','PARTIALLY_PAID','VOID','CREDITED'); issued_at TIMESTAMPTZ NULL; due_at TIMESTAMPTZ NULL; pdf_storage_key TEXT NULL; billing_snapshot JSONB. UNIQUE(organization_id,invoice_number), UNIQUE(id,user_id,currency), partial UNIQUE(charging_session_id) where charging_session_id is not null, partial UNIQUE(reservation_id) where reservation_id is not null, INDEX(user_id,issued_at DESC); CHECK exactly one of charging_session/reservation is present; FK(charging_session_id,user_id,organization_id) -> charging_sessions(id,user_id,organization_id) when present; FK(reservation_id,user_id,organization_id) -> reservations(id,user_id,organization_id) when present. Immutable after issue except status derived from settled allocations/credit notes; billing snapshot contains legal names, tax treatment, address and tariff details. When the organization has a commission rate at issue, `billing_snapshot.commission.ratePercent` stores it; a trigger refuses any change to that key after DRAFT.

### invoice_items
invoice_id UUID FK invoices; description VARCHAR(255); item_type VARCHAR(30); quantity NUMERIC(20,6); unit_price NUMERIC(20,6); tax_rate NUMERIC(7,4) DEFAULT 0; tax_amount NUMERIC(20,6); line_total NUMERIC(20,6). CHECK quantity>=0 and line_total>=0. Immutable after invoice issue.

### invoice_settlements
invoice_id UUID; user_id UUID; payment_id UUID NULL; wallet_transaction_id UUID NULL; amount_applied NUMERIC(20,6); currency CHAR(3); applied_at TIMESTAMPTZ; idempotency_key VARCHAR(150). CHECK exactly one funding source is present; CHECK amount_applied>0; FK(invoice_id,user_id,currency) -> invoices(id,user_id,currency); FK(payment_id,user_id,currency) -> payments(id,user_id,currency) when present; FK(wallet_transaction_id,user_id,currency) -> wallet_transactions(id,user_id,currency) when present; UNIQUE(invoice_id,idempotency_key), partial UNIQUE(payment_id) where non-null, partial UNIQUE(wallet_transaction_id) where non-null; INDEX(invoice_id,applied_at). Multiple settlement rows allow wallet plus provider payment. An immediate trigger takes invoice/source row locks and enforces owner/currency, payable invoice status, captured or posted source state, unrefunded source amount, invoice grand-total cap and matching charging-session/reservation purpose. Payment capture/state changes cannot invalidate existing allocations. Settlements are immutable. Refunding an already allocated payment currently fails closed; implement the linked credit-note/reversal accounting workflow before enabling that case, without deleting financial evidence.

### credit_notes
invoice_id UUID FK invoices; credit_note_number VARCHAR(60); amount NUMERIC(20,6); currency CHAR(3); reason TEXT; issued_at TIMESTAMPTZ. UNIQUE(credit_note_number); CHECK amount>0. Issued notes are immutable.

### organization_financial_entries
organization_id UUID FK organizations; currency CHAR(3); entry_type VARCHAR(20) CHECK IN ('SETTLEMENT','REFUND','PAYOUT','PAYOUT_REVERSAL'); station_id UUID NULL; invoice_id UUID NULL; invoice_settlement_id UUID FK invoice_settlements NULL; wallet_transaction_id UUID FK wallet_transactions NULL; statement_id UUID NULL; reverses_entry_id UUID NULL; reversal_type VARCHAR(20) NULL CHECK IN ('RETURNED','FAILED','RECORDED_IN_ERROR'); commission_rate_percent NUMERIC(7,4) NULL; gross_amount, tax_amount, commission_amount, payable_amount NUMERIC(20,6); bank_reference VARCHAR(100) NULL; bank_event_at TIMESTAMPTZ NULL; recorded_by_user_id UUID FK users NULL; idempotency_key VARCHAR(150) NULL; reason VARCHAR(500) NULL; posted_at, created_at TIMESTAMPTZ. No updated_at: rows are immutable. Composite FKs keep station, invoice currency, statement and reversed entry in the same organization and currency where applicable. A CHECK defines the required and forbidden columns of each type. Partial UNIQUE(invoice_settlement_id), UNIQUE(wallet_transaction_id), UNIQUE(reverses_entry_id), UNIQUE(organization_id,idempotency_key); INDEX(organization_id,currency,posted_at DESC,id), INDEX(invoice_id), INDEX(statement_id) and an INDEX on the normalized bank reference. Amounts are signed and the organization balance is SUM(payable_amount). The insert trigger sets `posted_at`, station, rate, tax, commission and payable, and enforces the payout and reversal rules. OWNER reads own rows through `org.reports.finance.read`; payment-writer context inserts settlements and refunds; platform context inserts payouts and reversals. Nobody updates or deletes.

### organization_statements
organization_id UUID FK organizations; currency CHAR(3); statement_month DATE (first day); timezone VARCHAR(60); period_start, period_end TIMESTAMPTZ; opening_balance, gross_collected, gross_refunded, tax_collected, tax_refunded, commission_earned, commission_reversed, payouts_total, payouts_reversed, closing_balance NUMERIC(20,6); finalized_at TIMESTAMPTZ; finalized_by_user_id UUID FK users NULL (NULL is the automatic worker); created_at TIMESTAMPTZ. No updated_at: rows are immutable. UNIQUE(organization_id,currency,statement_month), UNIQUE(id,organization_id,currency). The insert trigger compares every total with the entries, requires the next completed month and refuses gaps. See [organization finance](ORGANIZATION-FINANCE.md) for the accounting rules of both tables.

## 6. Customer services and reliability

### user_favorite_stations
user_id UUID FK users; station_id UUID FK stations; created_at TIMESTAMPTZ DEFAULT now(). PRIMARY KEY(user_id,station_id); no id/updated_at.

### station_reviews
station_id UUID FK stations; user_id UUID FK users; charging_session_id UUID FK charging_sessions NULL; rating SMALLINT CHECK BETWEEN 1 AND 5; review_text TEXT NULL; status VARCHAR(20); reviewed_at TIMESTAMPTZ NULL. UNIQUE(id,user_id,station_id); FK(charging_session_id,user_id,station_id) -> charging_sessions(id,user_id,station_id) when present. Require a verified session if verified-only policy is enabled.

### notification_preferences
user_id UUID FK users; channel VARCHAR(20); category VARCHAR(50); enabled BOOLEAN DEFAULT true. UNIQUE(user_id,channel,category).

### device_push_tokens
user_id UUID FK users; provider VARCHAR(20); token_hash VARCHAR(255) UNIQUE; encrypted_token TEXT; device_id VARCHAR(255) NULL; platform VARCHAR(20); last_seen_at TIMESTAMPTZ NULL; revoked_at TIMESTAMPTZ NULL.

### notifications
user_id UUID FK users; category VARCHAR(50); title VARCHAR(200); body TEXT; data JSONB DEFAULT '{}'; read_at TIMESTAMPTZ NULL; sent_at TIMESTAMPTZ NULL; delivery_status VARCHAR(20). INDEX(user_id,created_at DESC).

### support_tickets
user_id UUID FK users; organization_id UUID FK organizations NULL; charging_session_id UUID FK charging_sessions NULL; station_id UUID FK stations NULL; ticket_number VARCHAR(40) UNIQUE; subject VARCHAR(200); category VARCHAR(50); priority VARCHAR(20); status VARCHAR(20); assigned_to_user_id UUID FK users NULL; resolved_at TIMESTAMPTZ NULL. FK(station_id,organization_id) -> stations(id,organization_id) when both present; FK(charging_session_id,organization_id) -> charging_sessions(id,organization_id) when both present. CHECK linked station/session requires organization_id; if both are present, use FK(charging_session_id,station_id,organization_id) -> charging_sessions(id,station_id,organization_id).

### support_messages
ticket_id UUID FK support_tickets; sender_user_id UUID FK users NULL; message TEXT; attachments JSONB DEFAULT '[]'; is_internal BOOLEAN DEFAULT false. Access follows ticket ownership and assigned support scope.

### coupons
organization_id UUID FK organizations; code VARCHAR(50); description TEXT NULL; discount_type VARCHAR(20); discount_value NUMERIC(20,6); max_discount_amount NUMERIC(20,6) NULL; minimum_order_amount NUMERIC(20,6) NULL; currency CHAR(3) NULL; total_redemption_limit INTEGER NULL; per_user_limit INTEGER NULL; valid_from TIMESTAMPTZ; valid_until TIMESTAMPTZ; status VARCHAR(20); is_public BOOLEAN DEFAULT false. UNIQUE(organization_id,code), UNIQUE(id,organization_id). Public discovery requires explicit publication. Validation obtains global and per-user redemption counts from a narrowly scoped security-definer function because customer RLS cannot expose other users' rows. Its EXECUTE privilege must be granted only to the runtime role; it returns no rows without an authenticated user context or for a private/inactive coupon. Validation does not redeem. Future redemption must enforce limits atomically under a lock; a validation result is advisory and can become stale.

### coupon_redemptions
coupon_id UUID; organization_id UUID; user_id UUID FK users; charging_session_id UUID FK charging_sessions NULL; reservation_id UUID FK reservations NULL; discount_amount NUMERIC(20,6); currency CHAR(3); redeemed_at TIMESTAMPTZ. CHECK num_nonnulls(charging_session_id,reservation_id)=1; FK(coupon_id,organization_id) -> coupons(id,organization_id); FK(charging_session_id,user_id,organization_id) -> charging_sessions(id,user_id,organization_id) when present; FK(reservation_id,user_id,organization_id) -> reservations(id,user_id,organization_id) when present; INDEX(coupon_id,user_id).

### audit_logs
organization_id UUID FK organizations NULL; actor_user_id UUID FK users NULL; action VARCHAR(120); resource_type VARCHAR(100); resource_id UUID NULL; ip_address INET NULL; user_agent TEXT NULL; before_data JSONB NULL; after_data JSONB NULL; occurred_at TIMESTAMPTZ. INDEX(organization_id,occurred_at DESC). Append-only; redact secrets/PII.

### idempotency_keys
scope VARCHAR(100); idempotency_key VARCHAR(150); request_hash VARCHAR(255); response_code INTEGER NULL; response_body JSONB NULL; status VARCHAR(20); expires_at TIMESTAMPTZ. UNIQUE(scope,idempotency_key). Do not cache secret response fields.

### outbox_events
aggregate_type VARCHAR(100); aggregate_id UUID; event_type VARCHAR(120); payload JSONB; occurred_at TIMESTAMPTZ; published_at TIMESTAMPTZ NULL; publish_attempts INTEGER DEFAULT 0; last_error TEXT NULL. Partial INDEX(occurred_at) WHERE published_at IS NULL. Write in the same DB transaction as critical state changes; durable internal processing is required even before Redis or a separate worker exists.

## 7. Integrity, state machines and read paths

**Required composite FK chain:** stations(id,organization_id); charging_devices(id,station_id,organization_id) and (id,organization_id); evses(id,charging_device_id,station_id,organization_id); connectors(id,evse_id,charging_device_id,station_id,organization_id) and (id,evse_id,charging_device_id). Referencing rows must carry the matching key components. Add real FKs for optional referenced resources where present; nullable composite FKs require explicit CHECKs or typed relationships so partial NULLs cannot bypass validation. User-owned optional vehicle/token/authorization references must be checked against the session user with composite user-aware FKs or equivalent database constraints. RLS is defense in depth, never a substitute for FKs.

**Relationship cardinalities:** One organization has many stations, devices, members, tariffs and reservations. One station has many devices; each device has many EVSEs; each EVSE has many connectors. A user has many vehicles, sessions, reservations, provider attempts and wallet transactions. Each user has at most one wallet per currency. A charging session has many meter values/events, at most one applied tariff snapshot and ordinarily at most one issued charging invoice. A reservation may retain failed start sessions for audit and safe retries, but has at most one live or completed charging session. The partial `sessions_reservation_uq` index covers PENDING, START_REQUESTED, CHARGING, STOP_REQUESTED and COMPLETED; FAILED attempts do not block a valid retry. A reservation stays CONFIRMED until verified physical start evidence moves it to ACTIVE, or its existing policy expires it. Each invoice has many items and settlements; each settlement has exactly one provider payment or wallet transaction. Each direct station belongs to exactly one organization.

**Status vocabularies:** Organization PENDING/ACTIVE/SUSPENDED/CLOSED; membership INVITED/ACTIVE/SUSPENDED/REVOKED; station DRAFT/ACTIVE/INACTIVE/MAINTENANCE; reservation PENDING/CONFIRMED/ACTIVE/COMPLETED/CANCELLED/EXPIRED/NO_SHOW; payment intent PENDING/REQUIRES_ACTION/AUTHORIZED/CAPTURED/FAILED/CANCELLED; provider payment PENDING/REQUIRES_ACTION/AUTHORIZED/CAPTURED/FAILED/PARTIALLY_REFUNDED/REFUNDED; refund PENDING/PROCESSING/SUCCEEDED/FAILED; wallet transaction PENDING/POSTED/REVERSED/FAILED; invoice DRAFT/ISSUED/PARTIALLY_PAID/PAID/VOID/CREDITED. Device/connector status vocabulary is in section 1. Every listed state requires a CHECK constraint in reviewed SQL.

**Charging transitions:** PENDING -> START_REQUESTED -> CHARGING -> STOP_REQUESTED -> COMPLETED. CHARGING may go directly to COMPLETED on a charger-initiated stop with final evidence. PENDING/START_REQUESTED may become FAILED or CANCELLED; CHARGING/STOP_REQUESTED may become FAILED only when physical outcome is confirmed as failed, otherwise retain an unresolved active state and flag reconciliation through event data/operator queue. Start-command ACK alone does not enter CHARGING; transaction evidence does. Stop-command ACK alone does not enter COMPLETED; final transaction/meter evidence does. Use transaction locks and the active-EVSE partial unique index. Events record every transition. Payment failure does not alter COMPLETED.

**Nearby map:** Request coordinates, bounded radius and filters. Query stations.location with ST_DWithin and GiST index; filter public/active, optional country_code, operator, opening hours and connector standards/power. Aggregate current connector states through EVSE/device with last-status/heartbeat freshness thresholds; offline/stale equipment counts as UNKNOWN, never AVAILABLE. Join applicable tariff only when known. Return one marker per physical station, distance in meters, availability counts, status timestamp and price indication. User coordinates need not be persisted. Introduce station_availability projection only after measured query cost justifies it.

**Retention and partitioning:** All event/meter tables are ordinary unpartitioned tables initially. Set retention for raw payloads, IPs, OTPs and telemetry based on actual requirements. If volume later requires time partitioning, design keys and unique constraints including the partition key before migration; PostgreSQL does not enforce a partitioned parent UUID-only unique/PK across time partitions. Test archive/restore before changing retention.

## 8. Deferred schema, merge decisions and boundaries

Removed geography catalog: countries, states, cities. Direct address/code columns replace their FKs. Removed user_addresses because saved addresses are not a confirmed feature; invoice billing_snapshot retains required billing information. Deferred vehicle_brands, vehicle_models and vehicle_model_connectors; simple vehicles plus vehicle_connectors cover initial compatibility. Merged rfid_cards into charging_tokens. Merged current protocol_connections state into charging_devices; distributed WebSocket routing remains an architecture concern when gateway scaling is needed. Deferred station_availability, firmware_releases, firmware_update_jobs, charger_configurations, webhook_endpoints and webhook_deliveries. Deferred network_partners, ocpi_credentials, external_locations, external_evses, external_connectors, external_sessions, partner_sync_cursors and cdrs until a real external network integration specifies IDs, credentials, tariffs, capabilities, session/CDR exchange and settlement. Direct partner/franchise organizations are always in organizations; OCPI partners are independent external networks. Charging history comes from charging_sessions, not CDRs.

No initial fleet, subscription, loyalty, Plug & Charge certificate lifecycle, V2G, franchise hierarchy, utility settlement or complex load-balancing tables. The future OCPI boundary is retained in architecture and requirements, without placeholder database records.

## 9. Decisions requiring business confirmation

Confirm initial charger hardware and supported OCPP commands, reservation timing/fee policy, payment providers by market, wallet legal/operating model, country-specific tax/invoice fields, review eligibility policy, support ownership, and telemetry/PII retention. These decisions set configuration and launch behavior; they do not authorize unrelated tables.
