CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "invoices" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "charging_session_id" UUID,
    "reservation_id" UUID,
    "invoice_number" VARCHAR(60) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "subtotal" DECIMAL(20,6) NOT NULL,
    "tax_total" DECIMAL(20,6) NOT NULL,
    "discount_total" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "grand_total" DECIMAL(20,6) NOT NULL,
    "status" VARCHAR(20) NOT NULL,
    "issued_at" TIMESTAMPTZ(6),
    "due_at" TIMESTAMPTZ(6),
    "pdf_storage_key" TEXT,
    "billing_snapshot" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoice_items" (
    "id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "description" VARCHAR(255) NOT NULL,
    "item_type" VARCHAR(30) NOT NULL,
    "quantity" DECIMAL(20,6) NOT NULL,
    "unit_price" DECIMAL(20,6) NOT NULL,
    "tax_rate" DECIMAL(7,4) NOT NULL DEFAULT 0,
    "tax_amount" DECIMAL(20,6) NOT NULL,
    "line_total" DECIMAL(20,6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invoice_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoice_settlements" (
    "id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "payment_id" UUID,
    "wallet_transaction_id" UUID,
    "amount_applied" DECIMAL(20,6) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "applied_at" TIMESTAMPTZ(6) NOT NULL,
    "idempotency_key" VARCHAR(150) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invoice_settlements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "credit_notes" (
    "id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "credit_note_number" VARCHAR(60) NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "issued_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "credit_notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qr_codes" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "station_id" UUID NOT NULL,
    "evse_id" UUID,
    "connector_id" UUID,
    "public_code_hash" VARCHAR(255) NOT NULL,
    "status" VARCHAR(20) NOT NULL,
    "issued_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "qr_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "charging_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token_uid_hash" VARCHAR(255) NOT NULL,
    "token_type" VARCHAR(20) NOT NULL,
    "issuer_organization_id" UUID,
    "status" VARCHAR(20) NOT NULL,
    "valid_from" TIMESTAMPTZ(6),
    "valid_until" TIMESTAMPTZ(6),
    "last_used_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "charging_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "charging_authorizations" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "charging_token_id" UUID,
    "organization_id" UUID NOT NULL,
    "station_id" UUID NOT NULL,
    "charging_device_id" UUID NOT NULL,
    "evse_id" UUID NOT NULL,
    "connector_id" UUID NOT NULL,
    "vehicle_id" UUID,
    "authorization_method" VARCHAR(30) NOT NULL,
    "status" VARCHAR(20) NOT NULL,
    "reason_code" VARCHAR(100),
    "authorized_at" TIMESTAMPTZ(6),
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "charging_authorizations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "charging_sessions" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "vehicle_id" UUID,
    "station_id" UUID NOT NULL,
    "charging_device_id" UUID NOT NULL,
    "evse_id" UUID NOT NULL,
    "connector_id" UUID NOT NULL,
    "charging_token_id" UUID,
    "reservation_id" UUID,
    "authorization_id" UUID,
    "protocol_transaction_id" VARCHAR(150),
    "status" VARCHAR(25) NOT NULL,
    "start_source" VARCHAR(30) NOT NULL,
    "started_at" TIMESTAMPTZ(6),
    "stopped_at" TIMESTAMPTZ(6),
    "start_meter_wh" DECIMAL(20,6),
    "end_meter_wh" DECIMAL(20,6),
    "energy_kwh" DECIMAL(20,6),
    "duration_seconds" BIGINT,
    "failure_code" VARCHAR(100),
    "failure_reason" TEXT,
    "completed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "charging_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "session_tariff_snapshots" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "charging_session_id" UUID NOT NULL,
    "tariff_id" UUID,
    "currency" CHAR(3) NOT NULL,
    "snapshot" JSONB NOT NULL,
    "calculated_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "session_tariff_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "meter_values" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "charging_session_id" UUID NOT NULL,
    "charging_device_id" UUID NOT NULL,
    "station_id" UUID NOT NULL,
    "evse_id" UUID NOT NULL,
    "connector_id" UUID NOT NULL,
    "measured_at" TIMESTAMPTZ(6) NOT NULL,
    "measurand" VARCHAR(80) NOT NULL,
    "value" DECIMAL(24,8) NOT NULL,
    "unit" VARCHAR(20) NOT NULL,
    "context" VARCHAR(50),
    "phase" VARCHAR(20),
    "source_protocol" VARCHAR(20) NOT NULL,
    "source_message_key" VARCHAR(255),
    "raw_event_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "meter_values_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "charging_session_events" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "charging_session_id" UUID NOT NULL,
    "event_type" VARCHAR(80) NOT NULL,
    "previous_status" VARCHAR(25),
    "new_status" VARCHAR(25),
    "event_data" JSONB NOT NULL DEFAULT '{}',
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "source" VARCHAR(30) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "charging_session_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "charging_session_adjustments" (
    "id" UUID NOT NULL,
    "charging_session_id" UUID NOT NULL,
    "adjustment_type" VARCHAR(30) NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "approved_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "charging_session_adjustments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_favorite_stations" (
    "user_id" UUID NOT NULL,
    "station_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_favorite_stations_pkey" PRIMARY KEY ("user_id","station_id")
);

-- CreateTable
CREATE TABLE "station_reviews" (
    "id" UUID NOT NULL,
    "station_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "charging_session_id" UUID,
    "rating" SMALLINT NOT NULL,
    "review_text" TEXT,
    "status" VARCHAR(20) NOT NULL,
    "reviewed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "station_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_preferences" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "channel" VARCHAR(20) NOT NULL,
    "category" VARCHAR(50) NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_preferences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "device_push_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "provider" VARCHAR(20) NOT NULL,
    "token_hash" VARCHAR(255) NOT NULL,
    "encrypted_token" TEXT NOT NULL,
    "device_id" VARCHAR(255),
    "platform" VARCHAR(20) NOT NULL,
    "last_seen_at" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "device_push_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "category" VARCHAR(50) NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "body" TEXT NOT NULL,
    "data" JSONB NOT NULL DEFAULT '{}',
    "read_at" TIMESTAMPTZ(6),
    "sent_at" TIMESTAMPTZ(6),
    "delivery_status" VARCHAR(20) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "support_tickets" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "organization_id" UUID,
    "charging_session_id" UUID,
    "station_id" UUID,
    "ticket_number" VARCHAR(40) NOT NULL,
    "subject" VARCHAR(200) NOT NULL,
    "category" VARCHAR(50) NOT NULL,
    "priority" VARCHAR(20) NOT NULL,
    "status" VARCHAR(20) NOT NULL,
    "assigned_to_user_id" UUID,
    "resolved_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_tickets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "support_messages" (
    "id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "sender_user_id" UUID,
    "message" TEXT NOT NULL,
    "attachments" JSONB NOT NULL DEFAULT '[]',
    "is_internal" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "coupons" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "code" VARCHAR(50) NOT NULL,
    "description" TEXT,
    "discount_type" VARCHAR(20) NOT NULL,
    "discount_value" DECIMAL(20,6) NOT NULL,
    "max_discount_amount" DECIMAL(20,6),
    "minimum_order_amount" DECIMAL(20,6),
    "currency" CHAR(3),
    "total_redemption_limit" INTEGER,
    "per_user_limit" INTEGER,
    "valid_from" TIMESTAMPTZ(6) NOT NULL,
    "valid_until" TIMESTAMPTZ(6) NOT NULL,
    "status" VARCHAR(20) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "coupons_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "coupon_redemptions" (
    "id" UUID NOT NULL,
    "coupon_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "charging_session_id" UUID,
    "reservation_id" UUID,
    "discount_amount" DECIMAL(20,6) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "redeemed_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "coupon_redemptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "charging_devices" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "station_id" UUID NOT NULL,
    "manufacturer" VARCHAR(120),
    "model" VARCHAR(120),
    "serial_number" VARCHAR(150),
    "firmware_version" VARCHAR(100),
    "protocol" VARCHAR(20) NOT NULL DEFAULT 'OCPP',
    "protocol_version" VARCHAR(20) NOT NULL,
    "charge_point_identity" VARCHAR(255) NOT NULL,
    "connection_status" VARCHAR(20) NOT NULL,
    "last_connected_at" TIMESTAMPTZ(6),
    "last_heartbeat_at" TIMESTAMPTZ(6),
    "security_profile" SMALLINT,
    "capabilities" JSONB NOT NULL DEFAULT '{}',
    "vendor_configuration" JSONB NOT NULL DEFAULT '{}',
    "commissioned_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "charging_devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "evses" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "station_id" UUID NOT NULL,
    "charging_device_id" UUID NOT NULL,
    "evse_uid" VARCHAR(100) NOT NULL,
    "evse_numeric_id" INTEGER,
    "status" VARCHAR(30) NOT NULL,
    "physical_reference" VARCHAR(100),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "evses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "connectors" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "station_id" UUID NOT NULL,
    "charging_device_id" UUID NOT NULL,
    "evse_id" UUID NOT NULL,
    "connector_number" INTEGER NOT NULL,
    "connector_standard" VARCHAR(40) NOT NULL,
    "connector_format" VARCHAR(30),
    "power_type" VARCHAR(20) NOT NULL,
    "max_voltage_v" DECIMAL(12,4),
    "max_amperage_a" DECIMAL(12,4),
    "max_power_kw" DECIMAL(12,4),
    "current_status" VARCHAR(30) NOT NULL,
    "last_status_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "connectors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "connector_status_history" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "connector_id" UUID NOT NULL,
    "status" VARCHAR(30) NOT NULL,
    "error_code" VARCHAR(100),
    "info" TEXT,
    "source" VARCHAR(30) NOT NULL,
    "recorded_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "connector_status_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "charger_capabilities" (
    "id" UUID NOT NULL,
    "charging_device_id" UUID NOT NULL,
    "capability_key" VARCHAR(100) NOT NULL,
    "is_supported" BOOLEAN NOT NULL,
    "configuration" JSONB NOT NULL DEFAULT '{}',
    "verified_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "charger_capabilities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "charger_credentials" (
    "id" UUID NOT NULL,
    "charging_device_id" UUID NOT NULL,
    "credential_type" VARCHAR(30) NOT NULL,
    "secret_reference" TEXT NOT NULL,
    "certificate_fingerprint" VARCHAR(255),
    "valid_from" TIMESTAMPTZ(6),
    "valid_until" TIMESTAMPTZ(6),
    "rotated_at" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "charger_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "charger_commands" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "charging_device_id" UUID NOT NULL,
    "charging_session_id" UUID,
    "command_type" VARCHAR(80) NOT NULL,
    "protocol_version" VARCHAR(20) NOT NULL,
    "command_payload" JSONB NOT NULL,
    "status" VARCHAR(20) NOT NULL,
    "idempotency_key" VARCHAR(150) NOT NULL,
    "requested_by_user_id" UUID,
    "requested_at" TIMESTAMPTZ(6) NOT NULL,
    "sent_at" TIMESTAMPTZ(6),
    "acknowledged_at" TIMESTAMPTZ(6),
    "completed_at" TIMESTAMPTZ(6),
    "error_code" VARCHAR(100),
    "error_message" TEXT,
    "expires_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "charger_commands_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "charger_events" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "charging_device_id" UUID NOT NULL,
    "protocol_version" VARCHAR(20) NOT NULL,
    "action" VARCHAR(100) NOT NULL,
    "message_id" VARCHAR(150),
    "direction" VARCHAR(10) NOT NULL,
    "payload" JSONB NOT NULL,
    "received_at" TIMESTAMPTZ(6) NOT NULL,
    "processed_at" TIMESTAMPTZ(6),
    "processing_status" VARCHAR(20) NOT NULL,
    "error" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "charger_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL,
    "organization_id" UUID,
    "actor_user_id" UUID,
    "action" VARCHAR(120) NOT NULL,
    "resource_type" VARCHAR(100) NOT NULL,
    "resource_id" UUID,
    "ip_address" INET,
    "user_agent" TEXT,
    "before_data" JSONB,
    "after_data" JSONB,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idempotency_keys" (
    "id" UUID NOT NULL,
    "scope" VARCHAR(100) NOT NULL,
    "idempotency_key" VARCHAR(150) NOT NULL,
    "request_hash" VARCHAR(255) NOT NULL,
    "response_code" INTEGER,
    "response_body" JSONB,
    "status" VARCHAR(20) NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL,
    "aggregate_type" VARCHAR(100) NOT NULL,
    "aggregate_id" UUID NOT NULL,
    "event_type" VARCHAR(120) NOT NULL,
    "payload" JSONB NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "published_at" TIMESTAMPTZ(6),
    "publish_attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organizations" (
    "id" UUID NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "slug" VARCHAR(220) NOT NULL,
    "legal_name" VARCHAR(255),
    "registration_number" VARCHAR(100),
    "tax_number" VARCHAR(100),
    "country_code" CHAR(2) NOT NULL,
    "default_currency" CHAR(3) NOT NULL,
    "default_timezone" VARCHAR(60) NOT NULL,
    "support_email" CITEXT,
    "support_phone_e164" VARCHAR(20),
    "logo_url" TEXT,
    "status" VARCHAR(20) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "organizations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organization_settings" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "public_station_listing" BOOLEAN NOT NULL DEFAULT true,
    "reservation_enabled" BOOLEAN NOT NULL DEFAULT false,
    "wallet_enabled" BOOLEAN NOT NULL DEFAULT false,
    "default_tax_inclusive" BOOLEAN NOT NULL DEFAULT false,
    "billing_settings" JSONB NOT NULL DEFAULT '{}',
    "notification_settings" JSONB NOT NULL DEFAULT '{}',
    "branding_settings" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "organization_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roles" (
    "id" UUID NOT NULL,
    "organization_id" UUID,
    "key" VARCHAR(100) NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "scope" VARCHAR(20) NOT NULL,
    "description" TEXT,
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "permissions" (
    "id" UUID NOT NULL,
    "key" VARCHAR(150) NOT NULL,
    "description" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "permissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "role_permissions" (
    "role_id" UUID NOT NULL,
    "permission_id" UUID NOT NULL,

    CONSTRAINT "role_permissions_pkey" PRIMARY KEY ("role_id","permission_id")
);

-- CreateTable
CREATE TABLE "user_platform_roles" (
    "user_id" UUID NOT NULL,
    "role_id" UUID NOT NULL,
    "role_scope" VARCHAR(20) NOT NULL DEFAULT 'PLATFORM',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_platform_roles_pkey" PRIMARY KEY ("user_id","role_id")
);

-- CreateTable
CREATE TABLE "organization_members" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role_id" UUID NOT NULL,
    "status" VARCHAR(20) NOT NULL,
    "access_scope" VARCHAR(20) NOT NULL,
    "invited_by_user_id" UUID,
    "joined_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "organization_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "station_staff_assignments" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "station_id" UUID NOT NULL,
    "organization_member_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "station_staff_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organization_invitations" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "email" CITEXT,
    "phone_e164" VARCHAR(20),
    "role_id" UUID NOT NULL,
    "token_hash" VARCHAR(255) NOT NULL,
    "invited_by_user_id" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "accepted_at" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "organization_invitations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_methods" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "provider" VARCHAR(40) NOT NULL,
    "provider_method_id" VARCHAR(255) NOT NULL,
    "method_type" VARCHAR(20) NOT NULL,
    "display_label" VARCHAR(100),
    "last_four" VARCHAR(4),
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "status" VARCHAR(20) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_methods_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_intents" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "organization_id" UUID,
    "purpose" VARCHAR(30) NOT NULL,
    "charging_session_id" UUID,
    "reservation_id" UUID,
    "wallet_id" UUID,
    "amount" DECIMAL(20,6) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "status" VARCHAR(25) NOT NULL,
    "idempotency_key" VARCHAR(150) NOT NULL,
    "expires_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_intents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payments" (
    "id" UUID NOT NULL,
    "payment_intent_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "payment_method_id" UUID,
    "provider" VARCHAR(40) NOT NULL,
    "provider_payment_id" VARCHAR(255),
    "provider_order_id" VARCHAR(255),
    "amount_authorized" DECIMAL(20,6),
    "amount_captured" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "currency" CHAR(3) NOT NULL,
    "status" VARCHAR(25) NOT NULL,
    "authorized_at" TIMESTAMPTZ(6),
    "captured_at" TIMESTAMPTZ(6),
    "failure_code" VARCHAR(100),
    "failure_message" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refunds" (
    "id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "provider" VARCHAR(40) NOT NULL,
    "provider_refund_id" VARCHAR(255),
    "amount" DECIMAL(20,6) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "status" VARCHAR(20) NOT NULL,
    "reason" TEXT,
    "processed_at" TIMESTAMPTZ(6),
    "idempotency_key" VARCHAR(150) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refunds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_webhook_events" (
    "id" UUID NOT NULL,
    "provider" VARCHAR(40) NOT NULL,
    "provider_event_id" VARCHAR(255) NOT NULL,
    "event_type" VARCHAR(100) NOT NULL,
    "payload" JSONB NOT NULL,
    "signature_verified" BOOLEAN NOT NULL,
    "processing_status" VARCHAR(20) NOT NULL,
    "received_at" TIMESTAMPTZ(6) NOT NULL,
    "processed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tariffs" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "description" TEXT,
    "currency" CHAR(3) NOT NULL,
    "tariff_type" VARCHAR(30) NOT NULL,
    "is_public" BOOLEAN NOT NULL DEFAULT true,
    "valid_from" TIMESTAMPTZ(6),
    "valid_to" TIMESTAMPTZ(6),
    "status" VARCHAR(20) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tariffs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tariff_elements" (
    "id" UUID NOT NULL,
    "tariff_id" UUID NOT NULL,
    "sequence" INTEGER NOT NULL,
    "restrictions" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tariff_elements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tariff_price_components" (
    "id" UUID NOT NULL,
    "tariff_element_id" UUID NOT NULL,
    "component_type" VARCHAR(20) NOT NULL,
    "price_per_unit" DECIMAL(20,6) NOT NULL,
    "step_size" INTEGER NOT NULL DEFAULT 1,
    "tax_rate" DECIMAL(7,4),
    "unit" VARCHAR(20) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tariff_price_components_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tariff_assignments" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "tariff_id" UUID NOT NULL,
    "station_id" UUID,
    "evse_id" UUID,
    "connector_id" UUID,
    "priority" SMALLINT NOT NULL DEFAULT 100,
    "valid_from" TIMESTAMPTZ(6),
    "valid_to" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tariff_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tax_rules" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "country_code" CHAR(2) NOT NULL,
    "region_code" VARCHAR(30),
    "name" VARCHAR(120) NOT NULL,
    "tax_code" VARCHAR(50),
    "rate" DECIMAL(7,4) NOT NULL,
    "inclusive" BOOLEAN NOT NULL DEFAULT false,
    "valid_from" TIMESTAMPTZ(6),
    "valid_to" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tax_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reservation_policies" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "max_duration_minutes" INTEGER NOT NULL,
    "max_advance_days" INTEGER NOT NULL,
    "grace_period_minutes" INTEGER NOT NULL DEFAULT 0,
    "cancellation_cutoff_minutes" INTEGER NOT NULL DEFAULT 0,
    "no_show_behavior" VARCHAR(30) NOT NULL,
    "reservation_fee" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "currency" CHAR(3) NOT NULL,
    "status" VARCHAR(20) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reservation_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reservations" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "vehicle_id" UUID,
    "station_id" UUID NOT NULL,
    "charging_device_id" UUID NOT NULL,
    "evse_id" UUID NOT NULL,
    "connector_id" UUID,
    "reservation_code" VARCHAR(40) NOT NULL,
    "status" VARCHAR(20) NOT NULL,
    "starts_at" TIMESTAMPTZ(6) NOT NULL,
    "ends_at" TIMESTAMPTZ(6) NOT NULL,
    "policy_snapshot" JSONB NOT NULL,
    "reservation_fee" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "currency" CHAR(3) NOT NULL,
    "cancelled_at" TIMESTAMPTZ(6),
    "cancellation_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reservations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reservation_events" (
    "id" UUID NOT NULL,
    "reservation_id" UUID NOT NULL,
    "event_type" VARCHAR(50) NOT NULL,
    "previous_status" VARCHAR(20),
    "new_status" VARCHAR(20),
    "event_data" JSONB NOT NULL DEFAULT '{}',
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reservation_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stations" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "slug" VARCHAR(220) NOT NULL,
    "description" TEXT,
    "address_line_1" VARCHAR(255) NOT NULL,
    "address_line_2" VARCHAR(255),
    "landmark" VARCHAR(255),
    "city" VARCHAR(120) NOT NULL,
    "state" VARCHAR(120),
    "state_code" VARCHAR(30),
    "country_code" CHAR(2) NOT NULL,
    "postal_code" VARCHAR(30),
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "location" geography(Point,4326) GENERATED ALWAYS AS (ST_SetSRID(ST_MakePoint("longitude", "latitude"), 4326)::geography) STORED,
    "timezone" VARCHAR(60) NOT NULL,
    "is_public" BOOLEAN NOT NULL DEFAULT true,
    "status" VARCHAR(20) NOT NULL,
    "opening_type" VARCHAR(20) NOT NULL,
    "support_phone_e164" VARCHAR(20),
    "support_email" CITEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "station_operating_hours" (
    "id" UUID NOT NULL,
    "station_id" UUID NOT NULL,
    "day_of_week" SMALLINT NOT NULL,
    "opens_at" TIME(6),
    "closes_at" TIME(6),
    "is_closed" BOOLEAN NOT NULL DEFAULT false,
    "valid_from" DATE,
    "valid_until" DATE,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "station_operating_hours_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "station_closures" (
    "id" UUID NOT NULL,
    "station_id" UUID NOT NULL,
    "starts_at" TIMESTAMPTZ(6) NOT NULL,
    "ends_at" TIMESTAMPTZ(6) NOT NULL,
    "reason" VARCHAR(255),
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "station_closures_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "amenities" (
    "id" UUID NOT NULL,
    "key" VARCHAR(80) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "icon_key" VARCHAR(80),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "amenities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "station_amenities" (
    "station_id" UUID NOT NULL,
    "amenity_id" UUID NOT NULL,
    "description" VARCHAR(255),

    CONSTRAINT "station_amenities_pkey" PRIMARY KEY ("station_id","amenity_id")
);

-- CreateTable
CREATE TABLE "station_media" (
    "id" UUID NOT NULL,
    "station_id" UUID NOT NULL,
    "media_url" TEXT NOT NULL,
    "media_type" VARCHAR(20) NOT NULL,
    "caption" VARCHAR(255),
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "station_media_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "first_name" VARCHAR(100) NOT NULL,
    "last_name" VARCHAR(100),
    "email" CITEXT,
    "phone_e164" VARCHAR(20),
    "profile_image_url" TEXT,
    "status" VARCHAR(20) NOT NULL,
    "email_verified_at" TIMESTAMPTZ(6),
    "phone_verified_at" TIMESTAMPTZ(6),
    "preferred_language" VARCHAR(10) NOT NULL DEFAULT 'en',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auth_identities" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "provider" VARCHAR(30) NOT NULL,
    "provider_subject" VARCHAR(255) NOT NULL,
    "provider_email" CITEXT,
    "verified_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "auth_identities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "otp_challenges" (
    "id" UUID NOT NULL,
    "user_id" UUID,
    "destination" VARCHAR(255) NOT NULL,
    "purpose" VARCHAR(30) NOT NULL,
    "otp_hash" VARCHAR(255) NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "verified_at" TIMESTAMPTZ(6),
    "attempts" SMALLINT NOT NULL DEFAULT 0,
    "max_attempts" SMALLINT NOT NULL,
    "request_ip" INET,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "otp_challenges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_sessions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "refresh_token_hash" VARCHAR(255) NOT NULL,
    "device_id" VARCHAR(255),
    "device_name" VARCHAR(150),
    "platform" VARCHAR(30),
    "ip_address" INET,
    "user_agent" TEXT,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "last_used_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vehicles" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "brand" VARCHAR(120) NOT NULL,
    "model" VARCHAR(150) NOT NULL,
    "model_year" SMALLINT,
    "registration_number" VARCHAR(30),
    "nickname" VARCHAR(100),
    "battery_capacity_kwh" DECIMAL(10,3),
    "vehicle_image_url" TEXT,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "status" VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vehicles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vehicle_connectors" (
    "vehicle_id" UUID NOT NULL,
    "connector_standard" VARCHAR(40) NOT NULL,
    "charging_type" VARCHAR(10) NOT NULL,

    CONSTRAINT "vehicle_connectors_pkey" PRIMARY KEY ("vehicle_id","connector_standard","charging_type")
);

-- CreateTable
CREATE TABLE "wallets" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "status" VARCHAR(20) NOT NULL,
    "balance_cached" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "version" BIGINT NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wallets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wallet_transactions" (
    "id" UUID NOT NULL,
    "wallet_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "transaction_type" VARCHAR(30) NOT NULL,
    "direction" VARCHAR(10) NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    "charging_session_id" UUID,
    "reservation_id" UUID,
    "topup_payment_id" UUID,
    "refund_payment_id" UUID,
    "reverses_transaction_id" UUID,
    "idempotency_key" VARCHAR(150) NOT NULL,
    "status" VARCHAR(20) NOT NULL,
    "description" TEXT,
    "posted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wallet_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "financial_ledger_entries" (
    "id" UUID NOT NULL,
    "transaction_group_id" UUID NOT NULL,
    "account_code" VARCHAR(80) NOT NULL,
    "organization_id" UUID,
    "user_id" UUID,
    "wallet_transaction_id" UUID,
    "payment_id" UUID,
    "debit_amount" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "credit_amount" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "currency" CHAR(3) NOT NULL,
    "posted_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "financial_ledger_entries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ix_invoices_user_id_issued_at_DESC" ON "invoices"("user_id", "issued_at" DESC);

-- CreateIndex
CREATE INDEX "ix_invoices_charging_session_id" ON "invoices"("charging_session_id");

-- CreateIndex
CREATE INDEX "ix_invoices_reservation_id" ON "invoices"("reservation_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_invoices_id_currency" ON "invoices"("id", "currency");

-- CreateIndex
CREATE UNIQUE INDEX "uq_invoices_id_user_id_currency" ON "invoices"("id", "user_id", "currency");

-- CreateIndex
CREATE UNIQUE INDEX "uq_invoices_organization_id_invoice_number" ON "invoices"("organization_id", "invoice_number");

-- CreateIndex
CREATE INDEX "ix_invoice_items_invoice_id" ON "invoice_items"("invoice_id");

-- CreateIndex
CREATE INDEX "ix_invoice_settlements_invoice_id_applied_at" ON "invoice_settlements"("invoice_id", "applied_at");

-- CreateIndex
CREATE UNIQUE INDEX "uq_invoice_settlements_invoice_id_idempotency_key" ON "invoice_settlements"("invoice_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "ix_credit_notes_invoice_id" ON "credit_notes"("invoice_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_credit_notes_credit_note_number" ON "credit_notes"("credit_note_number");

-- CreateIndex
CREATE UNIQUE INDEX "uq_qr_codes_public_code_hash" ON "qr_codes"("public_code_hash");

-- CreateIndex
CREATE INDEX "ix_charging_tokens_issuer_organization_id" ON "charging_tokens"("issuer_organization_id");

-- CreateIndex
CREATE INDEX "ix_charging_tokens_user_id" ON "charging_tokens"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_charging_tokens_id_user_id" ON "charging_tokens"("id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_charging_tokens_token_uid_hash" ON "charging_tokens"("token_uid_hash");

-- CreateIndex
CREATE INDEX "ix_charging_authorizations_user_id_created_at_DESC" ON "charging_authorizations"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "ix_charging_authorizations_charging_token_id" ON "charging_authorizations"("charging_token_id");

-- CreateIndex
CREATE INDEX "ix_charging_authorizations_vehicle_id" ON "charging_authorizations"("vehicle_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_charging_authorizations_id_user_id_station_id__38c9cf9c0e" ON "charging_authorizations"("id", "user_id", "station_id", "evse_id", "connector_id", "organization_id");

-- CreateIndex
CREATE INDEX "ix_charging_sessions_organization_id_created_at_DESC" ON "charging_sessions"("organization_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "ix_charging_sessions_station_id_created_at_DESC" ON "charging_sessions"("station_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "ix_charging_sessions_user_id_created_at_DESC" ON "charging_sessions"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "ix_charging_sessions_authorization_id" ON "charging_sessions"("authorization_id");

-- CreateIndex
CREATE INDEX "ix_charging_sessions_charging_token_id" ON "charging_sessions"("charging_token_id");

-- CreateIndex
CREATE INDEX "ix_charging_sessions_reservation_id" ON "charging_sessions"("reservation_id");

-- CreateIndex
CREATE INDEX "ix_charging_sessions_vehicle_id" ON "charging_sessions"("vehicle_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_charging_sessions_id_organization_id" ON "charging_sessions"("id", "organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_charging_sessions_id_station_id_organization_id" ON "charging_sessions"("id", "station_id", "organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_charging_sessions_id_user_id" ON "charging_sessions"("id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_charging_sessions_id_user_id_organization_id" ON "charging_sessions"("id", "user_id", "organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_charging_sessions_id_user_id_station_id" ON "charging_sessions"("id", "user_id", "station_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_charging_sessions_id_user_id_station_id_evse_i_6fd1a35d0d" ON "charging_sessions"("id", "user_id", "station_id", "evse_id", "connector_id", "organization_id");

-- CreateIndex
CREATE INDEX "ix_session_tariff_snapshots_organization_id" ON "session_tariff_snapshots"("organization_id");

-- CreateIndex
CREATE INDEX "ix_session_tariff_snapshots_tariff_id" ON "session_tariff_snapshots"("tariff_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_session_tariff_snapshots_charging_session_id" ON "session_tariff_snapshots"("charging_session_id");

-- CreateIndex
CREATE INDEX "ix_meter_values_charging_device_id_measured_at_DESC" ON "meter_values"("charging_device_id", "measured_at" DESC);

-- CreateIndex
CREATE INDEX "ix_meter_values_charging_session_id_measured_at" ON "meter_values"("charging_session_id", "measured_at");

-- CreateIndex
CREATE INDEX "ix_meter_values_raw_event_id" ON "meter_values"("raw_event_id");

-- CreateIndex
CREATE INDEX "ix_charging_session_events_charging_session_id_occurred_at" ON "charging_session_events"("charging_session_id", "occurred_at");

-- CreateIndex
CREATE INDEX "ix_charging_session_adjustments_approved_by_user_id" ON "charging_session_adjustments"("approved_by_user_id");

-- CreateIndex
CREATE INDEX "ix_charging_session_adjustments_charging_session_id" ON "charging_session_adjustments"("charging_session_id");

-- CreateIndex
CREATE INDEX "ix_user_favorite_stations_station_id" ON "user_favorite_stations"("station_id");

-- CreateIndex
CREATE INDEX "ix_user_favorite_stations_user_id" ON "user_favorite_stations"("user_id");

-- CreateIndex
CREATE INDEX "ix_station_reviews_charging_session_id" ON "station_reviews"("charging_session_id");

-- CreateIndex
CREATE INDEX "ix_station_reviews_station_id" ON "station_reviews"("station_id");

-- CreateIndex
CREATE INDEX "ix_station_reviews_user_id" ON "station_reviews"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_station_reviews_id_user_id_station_id" ON "station_reviews"("id", "user_id", "station_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_notification_preferences_user_id_channel_category" ON "notification_preferences"("user_id", "channel", "category");

-- CreateIndex
CREATE INDEX "ix_device_push_tokens_user_id" ON "device_push_tokens"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_device_push_tokens_token_hash" ON "device_push_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "ix_notifications_user_id_created_at_DESC" ON "notifications"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "ix_support_tickets_assigned_to_user_id" ON "support_tickets"("assigned_to_user_id");

-- CreateIndex
CREATE INDEX "ix_support_tickets_charging_session_id" ON "support_tickets"("charging_session_id");

-- CreateIndex
CREATE INDEX "ix_support_tickets_organization_id" ON "support_tickets"("organization_id");

-- CreateIndex
CREATE INDEX "ix_support_tickets_station_id" ON "support_tickets"("station_id");

-- CreateIndex
CREATE INDEX "ix_support_tickets_user_id" ON "support_tickets"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_support_tickets_ticket_number" ON "support_tickets"("ticket_number");

-- CreateIndex
CREATE INDEX "ix_support_messages_sender_user_id" ON "support_messages"("sender_user_id");

-- CreateIndex
CREATE INDEX "ix_support_messages_ticket_id" ON "support_messages"("ticket_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_coupons_id_organization_id" ON "coupons"("id", "organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_coupons_organization_id_code" ON "coupons"("organization_id", "code");

-- CreateIndex
CREATE INDEX "ix_coupon_redemptions_coupon_id_user_id" ON "coupon_redemptions"("coupon_id", "user_id");

-- CreateIndex
CREATE INDEX "ix_coupon_redemptions_charging_session_id" ON "coupon_redemptions"("charging_session_id");

-- CreateIndex
CREATE INDEX "ix_coupon_redemptions_reservation_id" ON "coupon_redemptions"("reservation_id");

-- CreateIndex
CREATE INDEX "ix_coupon_redemptions_user_id" ON "coupon_redemptions"("user_id");

-- CreateIndex
CREATE INDEX "ix_charging_devices_station_id_connection_status" ON "charging_devices"("station_id", "connection_status");

-- CreateIndex
CREATE UNIQUE INDEX "uq_charging_devices_charge_point_identity" ON "charging_devices"("charge_point_identity");

-- CreateIndex
CREATE UNIQUE INDEX "uq_charging_devices_id_organization_id" ON "charging_devices"("id", "organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_charging_devices_id_station_id_organization_id" ON "charging_devices"("id", "station_id", "organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_evses_charging_device_id_evse_uid" ON "evses"("charging_device_id", "evse_uid");

-- CreateIndex
CREATE UNIQUE INDEX "uq_evses_id_charging_device_id_station_id_organization_id" ON "evses"("id", "charging_device_id", "station_id", "organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_evses_id_organization_id" ON "evses"("id", "organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_evses_id_station_id_organization_id" ON "evses"("id", "station_id", "organization_id");

-- CreateIndex
CREATE INDEX "ix_connectors_station_id_current_status" ON "connectors"("station_id", "current_status");

-- CreateIndex
CREATE UNIQUE INDEX "uq_connectors_evse_id_connector_number" ON "connectors"("evse_id", "connector_number");

-- CreateIndex
CREATE UNIQUE INDEX "uq_connectors_id_evse_id" ON "connectors"("id", "evse_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_connectors_id_evse_id_charging_device_id" ON "connectors"("id", "evse_id", "charging_device_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_connectors_id_evse_id_charging_device_id_stati_f03ebd0e5f" ON "connectors"("id", "evse_id", "charging_device_id", "station_id", "organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_connectors_id_organization_id" ON "connectors"("id", "organization_id");

-- CreateIndex
CREATE INDEX "ix_connector_status_history_connector_id_recorded_at_DESC" ON "connector_status_history"("connector_id", "recorded_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "uq_charger_capabilities_charging_device_id_capability_key" ON "charger_capabilities"("charging_device_id", "capability_key");

-- CreateIndex
CREATE INDEX "ix_charger_credentials_charging_device_id" ON "charger_credentials"("charging_device_id");

-- CreateIndex
CREATE INDEX "ix_charger_commands_requested_by_user_id" ON "charger_commands"("requested_by_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_charger_commands_charging_device_id_idempotency_key" ON "charger_commands"("charging_device_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "ix_charger_events_charging_device_id_received_at_DESC" ON "charger_events"("charging_device_id", "received_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "uq_charger_events_id_organization_id" ON "charger_events"("id", "organization_id");

-- CreateIndex
CREATE INDEX "ix_audit_logs_organization_id_occurred_at_DESC" ON "audit_logs"("organization_id", "occurred_at" DESC);

-- CreateIndex
CREATE INDEX "ix_audit_logs_actor_user_id" ON "audit_logs"("actor_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_idempotency_keys_scope_idempotency_key" ON "idempotency_keys"("scope", "idempotency_key");

-- CreateIndex
CREATE INDEX "ix_outbox_events_occurred_at" ON "outbox_events"("occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "uq_organizations_slug" ON "organizations"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "uq_organization_settings_organization_id" ON "organization_settings"("organization_id");

-- CreateIndex
CREATE INDEX "ix_roles_organization_id" ON "roles"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_roles_id_organization_id" ON "roles"("id", "organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_roles_id_scope" ON "roles"("id", "scope");

-- CreateIndex
CREATE UNIQUE INDEX "uq_permissions_key" ON "permissions"("key");

-- CreateIndex
CREATE INDEX "ix_role_permissions_permission_id" ON "role_permissions"("permission_id");

-- CreateIndex
CREATE INDEX "ix_role_permissions_role_id" ON "role_permissions"("role_id");

-- CreateIndex
CREATE INDEX "ix_user_platform_roles_user_id" ON "user_platform_roles"("user_id");

-- CreateIndex
CREATE INDEX "ix_organization_members_user_id_status" ON "organization_members"("user_id", "status");

-- CreateIndex
CREATE INDEX "ix_organization_members_invited_by_user_id" ON "organization_members"("invited_by_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_organization_members_id_organization_id" ON "organization_members"("id", "organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_organization_members_organization_id_user_id" ON "organization_members"("organization_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_station_staff_assignments_organization_member__48a819ff97" ON "station_staff_assignments"("organization_member_id", "station_id");

-- CreateIndex
CREATE INDEX "ix_organization_invitations_invited_by_user_id" ON "organization_invitations"("invited_by_user_id");

-- CreateIndex
CREATE INDEX "ix_organization_invitations_organization_id" ON "organization_invitations"("organization_id");

-- CreateIndex
CREATE INDEX "ix_payment_methods_user_id" ON "payment_methods"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_payment_methods_id_user_id" ON "payment_methods"("id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_payment_methods_provider_provider_method_id" ON "payment_methods"("provider", "provider_method_id");

-- CreateIndex
CREATE INDEX "ix_payment_intents_charging_session_id" ON "payment_intents"("charging_session_id");

-- CreateIndex
CREATE INDEX "ix_payment_intents_organization_id" ON "payment_intents"("organization_id");

-- CreateIndex
CREATE INDEX "ix_payment_intents_reservation_id" ON "payment_intents"("reservation_id");

-- CreateIndex
CREATE INDEX "ix_payment_intents_wallet_id" ON "payment_intents"("wallet_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_payment_intents_id_user_id_currency" ON "payment_intents"("id", "user_id", "currency");

-- CreateIndex
CREATE UNIQUE INDEX "uq_payment_intents_user_id_idempotency_key" ON "payment_intents"("user_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "ix_payments_payment_intent_id_status" ON "payments"("payment_intent_id", "status");

-- CreateIndex
CREATE INDEX "ix_payments_payment_method_id" ON "payments"("payment_method_id");

-- CreateIndex
CREATE INDEX "ix_payments_user_id" ON "payments"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_payments_id_currency" ON "payments"("id", "currency");

-- CreateIndex
CREATE UNIQUE INDEX "uq_payments_id_user_id_currency" ON "payments"("id", "user_id", "currency");

-- CreateIndex
CREATE UNIQUE INDEX "uq_refunds_payment_id_idempotency_key" ON "refunds"("payment_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "uq_payment_webhook_events_provider_provider_event_id" ON "payment_webhook_events"("provider", "provider_event_id");

-- CreateIndex
CREATE INDEX "ix_tariffs_organization_id_status_valid_from_valid_to" ON "tariffs"("organization_id", "status", "valid_from", "valid_to");

-- CreateIndex
CREATE UNIQUE INDEX "uq_tariffs_id_organization_id" ON "tariffs"("id", "organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_tariff_elements_tariff_id_sequence" ON "tariff_elements"("tariff_id", "sequence");

-- CreateIndex
CREATE INDEX "ix_tariff_price_components_tariff_element_id" ON "tariff_price_components"("tariff_element_id");

-- CreateIndex
CREATE INDEX "ix_tax_rules_organization_id" ON "tax_rules"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_reservation_policies_organization_id" ON "reservation_policies"("organization_id");

-- CreateIndex
CREATE INDEX "ix_reservations_user_id" ON "reservations"("user_id");

-- CreateIndex
CREATE INDEX "ix_reservations_vehicle_id" ON "reservations"("vehicle_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_reservations_id_user_id" ON "reservations"("id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_reservations_id_user_id_organization_id" ON "reservations"("id", "user_id", "organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_reservations_id_user_id_station_id_evse_id_org_9fa8c4c08b" ON "reservations"("id", "user_id", "station_id", "evse_id", "organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_reservations_reservation_code" ON "reservations"("reservation_code");

-- CreateIndex
CREATE INDEX "ix_reservation_events_reservation_id_occurred_at" ON "reservation_events"("reservation_id", "occurred_at");

-- CreateIndex
CREATE INDEX "ix_stations_country_code_status" ON "stations"("country_code", "status");

-- CreateIndex
CREATE INDEX "ix_stations_organization_id_status" ON "stations"("organization_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "uq_stations_id_organization_id" ON "stations"("id", "organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_stations_organization_id_slug" ON "stations"("organization_id", "slug");

-- CreateIndex
CREATE INDEX "ix_station_operating_hours_station_id_day_of_week" ON "station_operating_hours"("station_id", "day_of_week");

-- CreateIndex
CREATE INDEX "ix_station_closures_station_id_starts_at_ends_at" ON "station_closures"("station_id", "starts_at", "ends_at");

-- CreateIndex
CREATE INDEX "ix_station_closures_created_by_user_id" ON "station_closures"("created_by_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_amenities_key" ON "amenities"("key");

-- CreateIndex
CREATE INDEX "ix_station_amenities_amenity_id" ON "station_amenities"("amenity_id");

-- CreateIndex
CREATE INDEX "ix_station_amenities_station_id" ON "station_amenities"("station_id");

-- CreateIndex
CREATE INDEX "ix_station_media_station_id_sort_order" ON "station_media"("station_id", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "uq_users_phone_e164" ON "users"("phone_e164");

-- CreateIndex
CREATE INDEX "ix_auth_identities_user_id" ON "auth_identities"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_auth_identities_provider_provider_subject" ON "auth_identities"("provider", "provider_subject");

-- CreateIndex
CREATE INDEX "ix_otp_challenges_destination_purpose_created_at" ON "otp_challenges"("destination", "purpose", "created_at");

-- CreateIndex
CREATE INDEX "ix_otp_challenges_expires_at" ON "otp_challenges"("expires_at");

-- CreateIndex
CREATE INDEX "ix_otp_challenges_user_id" ON "otp_challenges"("user_id");

-- CreateIndex
CREATE INDEX "ix_user_sessions_user_id_expires_at" ON "user_sessions"("user_id", "expires_at");

-- CreateIndex
CREATE INDEX "ix_vehicles_user_id_status" ON "vehicles"("user_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "uq_vehicles_id_user_id" ON "vehicles"("id", "user_id");

-- CreateIndex
CREATE INDEX "ix_vehicle_connectors_vehicle_id" ON "vehicle_connectors"("vehicle_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_wallets_id_user_id_currency" ON "wallets"("id", "user_id", "currency");

-- CreateIndex
CREATE UNIQUE INDEX "uq_wallets_user_id_currency" ON "wallets"("user_id", "currency");

-- CreateIndex
CREATE INDEX "ix_wallet_transactions_wallet_id_created_at_DESC" ON "wallet_transactions"("wallet_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "ix_wallet_transactions_charging_session_id" ON "wallet_transactions"("charging_session_id");

-- CreateIndex
CREATE INDEX "ix_wallet_transactions_refund_payment_id" ON "wallet_transactions"("refund_payment_id");

-- CreateIndex
CREATE INDEX "ix_wallet_transactions_reservation_id" ON "wallet_transactions"("reservation_id");

-- CreateIndex
CREATE INDEX "ix_wallet_transactions_reverses_transaction_id" ON "wallet_transactions"("reverses_transaction_id");

-- CreateIndex
CREATE INDEX "ix_wallet_transactions_topup_payment_id" ON "wallet_transactions"("topup_payment_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_wallet_transactions_id_user_id_currency" ON "wallet_transactions"("id", "user_id", "currency");

-- CreateIndex
CREATE UNIQUE INDEX "uq_wallet_transactions_id_wallet_id" ON "wallet_transactions"("id", "wallet_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_wallet_transactions_wallet_id_idempotency_key" ON "wallet_transactions"("wallet_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "ix_financial_ledger_entries_transaction_group_id_currency" ON "financial_ledger_entries"("transaction_group_id", "currency");

-- CreateIndex
CREATE INDEX "ix_financial_ledger_entries_wallet_transaction_id" ON "financial_ledger_entries"("wallet_transaction_id");

-- CreateIndex
CREATE INDEX "ix_financial_ledger_entries_organization_id" ON "financial_ledger_entries"("organization_id");

-- CreateIndex
CREATE INDEX "ix_financial_ledger_entries_payment_id" ON "financial_ledger_entries"("payment_id");

-- CreateIndex
CREATE INDEX "ix_financial_ledger_entries_user_id" ON "financial_ledger_entries"("user_id");

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "fk_invoices_charging_session_id_user_id_organizat_5193199b92" FOREIGN KEY ("charging_session_id", "user_id", "organization_id") REFERENCES "charging_sessions"("id", "user_id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "fk_invoices_reservation_id_user_id_organization_i_969bb8a9b2" FOREIGN KEY ("reservation_id", "user_id", "organization_id") REFERENCES "reservations"("id", "user_id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "fk_invoices_organization_id_organizations" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "fk_invoices_user_id_users" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "invoice_items" ADD CONSTRAINT "fk_invoice_items_invoice_id_invoices" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "invoice_settlements" ADD CONSTRAINT "fk_invoice_settlements_invoice_id_user_id_currency_invoices" FOREIGN KEY ("invoice_id", "user_id", "currency") REFERENCES "invoices"("id", "user_id", "currency") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "invoice_settlements" ADD CONSTRAINT "fk_invoice_settlements_payment_id_user_id_currency_payments" FOREIGN KEY ("payment_id", "user_id", "currency") REFERENCES "payments"("id", "user_id", "currency") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "invoice_settlements" ADD CONSTRAINT "fk_invoice_settlements_wallet_transaction_id_user_4cb46e919d" FOREIGN KEY ("wallet_transaction_id", "user_id", "currency") REFERENCES "wallet_transactions"("id", "user_id", "currency") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "credit_notes" ADD CONSTRAINT "fk_credit_notes_invoice_id_currency_invoices" FOREIGN KEY ("invoice_id", "currency") REFERENCES "invoices"("id", "currency") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "qr_codes" ADD CONSTRAINT "fk_qr_codes_evse_id_station_id_organization_id_evses" FOREIGN KEY ("evse_id", "station_id", "organization_id") REFERENCES "evses"("id", "station_id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "qr_codes" ADD CONSTRAINT "fk_qr_codes_connector_id_evse_id_connectors" FOREIGN KEY ("connector_id", "evse_id") REFERENCES "connectors"("id", "evse_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "qr_codes" ADD CONSTRAINT "fk_qr_codes_station_id_organization_id_stations" FOREIGN KEY ("station_id", "organization_id") REFERENCES "stations"("id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "charging_tokens" ADD CONSTRAINT "fk_charging_tokens_issuer_organization_id_organizations" FOREIGN KEY ("issuer_organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "charging_tokens" ADD CONSTRAINT "fk_charging_tokens_user_id_users" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "charging_authorizations" ADD CONSTRAINT "fk_charging_authorizations_connector_id_evse_id_c_1844bdfa94" FOREIGN KEY ("connector_id", "evse_id", "charging_device_id", "station_id", "organization_id") REFERENCES "connectors"("id", "evse_id", "charging_device_id", "station_id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "charging_authorizations" ADD CONSTRAINT "fk_charging_authorizations_charging_token_id_user_e3e3d93c43" FOREIGN KEY ("charging_token_id", "user_id") REFERENCES "charging_tokens"("id", "user_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "charging_authorizations" ADD CONSTRAINT "fk_charging_authorizations_vehicle_id_user_id_vehicles" FOREIGN KEY ("vehicle_id", "user_id") REFERENCES "vehicles"("id", "user_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "charging_authorizations" ADD CONSTRAINT "fk_charging_authorizations_user_id_users" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "charging_sessions" ADD CONSTRAINT "fk_charging_sessions_authorization_id_user_id_sta_b1c7d66703" FOREIGN KEY ("authorization_id", "user_id", "station_id", "evse_id", "connector_id", "organization_id") REFERENCES "charging_authorizations"("id", "user_id", "station_id", "evse_id", "connector_id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "charging_sessions" ADD CONSTRAINT "fk_charging_sessions_connector_id_evse_id_chargin_64ba838358" FOREIGN KEY ("connector_id", "evse_id", "charging_device_id", "station_id", "organization_id") REFERENCES "connectors"("id", "evse_id", "charging_device_id", "station_id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "charging_sessions" ADD CONSTRAINT "fk_charging_sessions_reservation_id_user_id_stati_e96a1d258c" FOREIGN KEY ("reservation_id", "user_id", "station_id", "evse_id", "organization_id") REFERENCES "reservations"("id", "user_id", "station_id", "evse_id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "charging_sessions" ADD CONSTRAINT "fk_charging_sessions_charging_token_id_user_id_ch_43d81a2379" FOREIGN KEY ("charging_token_id", "user_id") REFERENCES "charging_tokens"("id", "user_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "charging_sessions" ADD CONSTRAINT "fk_charging_sessions_vehicle_id_user_id_vehicles" FOREIGN KEY ("vehicle_id", "user_id") REFERENCES "vehicles"("id", "user_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "charging_sessions" ADD CONSTRAINT "fk_charging_sessions_user_id_users" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "session_tariff_snapshots" ADD CONSTRAINT "fk_session_tariff_snapshots_charging_session_id_o_8db19da69e" FOREIGN KEY ("charging_session_id", "organization_id") REFERENCES "charging_sessions"("id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "session_tariff_snapshots" ADD CONSTRAINT "fk_session_tariff_snapshots_tariff_id_organizatio_09b1d456d1" FOREIGN KEY ("tariff_id", "organization_id") REFERENCES "tariffs"("id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "session_tariff_snapshots" ADD CONSTRAINT "fk_session_tariff_snapshots_organization_id_organizations" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "meter_values" ADD CONSTRAINT "fk_meter_values_connector_id_evse_id_charging_dev_c06391eab1" FOREIGN KEY ("connector_id", "evse_id", "charging_device_id", "station_id", "organization_id") REFERENCES "connectors"("id", "evse_id", "charging_device_id", "station_id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "meter_values" ADD CONSTRAINT "fk_meter_values_raw_event_id_organization_id_charger_events" FOREIGN KEY ("raw_event_id", "organization_id") REFERENCES "charger_events"("id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "meter_values" ADD CONSTRAINT "fk_meter_values_charging_session_id_organization__4cd58e5789" FOREIGN KEY ("charging_session_id", "organization_id") REFERENCES "charging_sessions"("id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "charging_session_events" ADD CONSTRAINT "fk_charging_session_events_charging_session_id_or_9105100827" FOREIGN KEY ("charging_session_id", "organization_id") REFERENCES "charging_sessions"("id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "charging_session_adjustments" ADD CONSTRAINT "fk_charging_session_adjustments_charging_session__aa08d8a184" FOREIGN KEY ("charging_session_id") REFERENCES "charging_sessions"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "charging_session_adjustments" ADD CONSTRAINT "fk_charging_session_adjustments_approved_by_user_id_users" FOREIGN KEY ("approved_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "user_favorite_stations" ADD CONSTRAINT "fk_user_favorite_stations_station_id_stations" FOREIGN KEY ("station_id") REFERENCES "stations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "user_favorite_stations" ADD CONSTRAINT "fk_user_favorite_stations_user_id_users" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "station_reviews" ADD CONSTRAINT "fk_station_reviews_charging_session_id_user_id_st_0ff014c3d3" FOREIGN KEY ("charging_session_id", "user_id", "station_id") REFERENCES "charging_sessions"("id", "user_id", "station_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "station_reviews" ADD CONSTRAINT "fk_station_reviews_station_id_stations" FOREIGN KEY ("station_id") REFERENCES "stations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "station_reviews" ADD CONSTRAINT "fk_station_reviews_user_id_users" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "notification_preferences" ADD CONSTRAINT "fk_notification_preferences_user_id_users" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "device_push_tokens" ADD CONSTRAINT "fk_device_push_tokens_user_id_users" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "fk_notifications_user_id_users" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "support_tickets" ADD CONSTRAINT "fk_support_tickets_charging_session_id_station_id_e8fdd91b3a" FOREIGN KEY ("charging_session_id", "station_id", "organization_id") REFERENCES "charging_sessions"("id", "station_id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "support_tickets" ADD CONSTRAINT "fk_support_tickets_station_id_organization_id_stations" FOREIGN KEY ("station_id", "organization_id") REFERENCES "stations"("id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "support_tickets" ADD CONSTRAINT "fk_support_tickets_organization_id_organizations" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "support_tickets" ADD CONSTRAINT "fk_support_tickets_assigned_to_user_id_users" FOREIGN KEY ("assigned_to_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "support_tickets" ADD CONSTRAINT "fk_support_tickets_user_id_users" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "support_messages" ADD CONSTRAINT "fk_support_messages_ticket_id_support_tickets" FOREIGN KEY ("ticket_id") REFERENCES "support_tickets"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "support_messages" ADD CONSTRAINT "fk_support_messages_sender_user_id_users" FOREIGN KEY ("sender_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "coupons" ADD CONSTRAINT "fk_coupons_organization_id_organizations" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "fk_coupon_redemptions_charging_session_id_user_id_c088efdc84" FOREIGN KEY ("charging_session_id", "user_id", "organization_id") REFERENCES "charging_sessions"("id", "user_id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "fk_coupon_redemptions_reservation_id_user_id_orga_22a3149481" FOREIGN KEY ("reservation_id", "user_id", "organization_id") REFERENCES "reservations"("id", "user_id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "fk_coupon_redemptions_coupon_id_organization_id_coupons" FOREIGN KEY ("coupon_id", "organization_id") REFERENCES "coupons"("id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "fk_coupon_redemptions_user_id_users" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "charging_devices" ADD CONSTRAINT "fk_charging_devices_station_id_organization_id_stations" FOREIGN KEY ("station_id", "organization_id") REFERENCES "stations"("id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "evses" ADD CONSTRAINT "fk_evses_charging_device_id_station_id_organizati_ff264cc3d0" FOREIGN KEY ("charging_device_id", "station_id", "organization_id") REFERENCES "charging_devices"("id", "station_id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "connectors" ADD CONSTRAINT "fk_connectors_evse_id_charging_device_id_station__d02c21e051" FOREIGN KEY ("evse_id", "charging_device_id", "station_id", "organization_id") REFERENCES "evses"("id", "charging_device_id", "station_id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "connector_status_history" ADD CONSTRAINT "fk_connector_status_history_connector_id_organiza_75596b3c79" FOREIGN KEY ("connector_id", "organization_id") REFERENCES "connectors"("id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "charger_capabilities" ADD CONSTRAINT "fk_charger_capabilities_charging_device_id_charging_devices" FOREIGN KEY ("charging_device_id") REFERENCES "charging_devices"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "charger_credentials" ADD CONSTRAINT "fk_charger_credentials_charging_device_id_charging_devices" FOREIGN KEY ("charging_device_id") REFERENCES "charging_devices"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "charger_commands" ADD CONSTRAINT "fk_charger_commands_charging_device_id_organizati_1ff7f43ae8" FOREIGN KEY ("charging_device_id", "organization_id") REFERENCES "charging_devices"("id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "charger_commands" ADD CONSTRAINT "fk_charger_commands_charging_session_id_organizat_bcab621e1c" FOREIGN KEY ("charging_session_id", "organization_id") REFERENCES "charging_sessions"("id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "charger_commands" ADD CONSTRAINT "fk_charger_commands_requested_by_user_id_users" FOREIGN KEY ("requested_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "charger_events" ADD CONSTRAINT "fk_charger_events_charging_device_id_organization_6d113f16c9" FOREIGN KEY ("charging_device_id", "organization_id") REFERENCES "charging_devices"("id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "fk_audit_logs_organization_id_organizations" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "fk_audit_logs_actor_user_id_users" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "organization_settings" ADD CONSTRAINT "fk_organization_settings_organization_id_organizations" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "roles" ADD CONSTRAINT "fk_roles_organization_id_organizations" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "role_permissions" ADD CONSTRAINT "fk_role_permissions_permission_id_permissions" FOREIGN KEY ("permission_id") REFERENCES "permissions"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "role_permissions" ADD CONSTRAINT "fk_role_permissions_role_id_roles" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "user_platform_roles" ADD CONSTRAINT "fk_user_platform_roles_role_id_role_scope_roles" FOREIGN KEY ("role_id", "role_scope") REFERENCES "roles"("id", "scope") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "user_platform_roles" ADD CONSTRAINT "fk_user_platform_roles_user_id_users" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "organization_members" ADD CONSTRAINT "fk_organization_members_role_id_organization_id_roles" FOREIGN KEY ("role_id", "organization_id") REFERENCES "roles"("id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "organization_members" ADD CONSTRAINT "fk_organization_members_organization_id_organizations" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "organization_members" ADD CONSTRAINT "fk_organization_members_invited_by_user_id_users" FOREIGN KEY ("invited_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "organization_members" ADD CONSTRAINT "fk_organization_members_user_id_users" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "station_staff_assignments" ADD CONSTRAINT "fk_station_staff_assignments_organization_member__244e198309" FOREIGN KEY ("organization_member_id", "organization_id") REFERENCES "organization_members"("id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "station_staff_assignments" ADD CONSTRAINT "fk_station_staff_assignments_station_id_organizat_14b4c8c944" FOREIGN KEY ("station_id", "organization_id") REFERENCES "stations"("id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "organization_invitations" ADD CONSTRAINT "fk_organization_invitations_role_id_organization_id_roles" FOREIGN KEY ("role_id", "organization_id") REFERENCES "roles"("id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "organization_invitations" ADD CONSTRAINT "fk_organization_invitations_organization_id_organizations" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "organization_invitations" ADD CONSTRAINT "fk_organization_invitations_invited_by_user_id_users" FOREIGN KEY ("invited_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "payment_methods" ADD CONSTRAINT "fk_payment_methods_user_id_users" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "payment_intents" ADD CONSTRAINT "fk_payment_intents_charging_session_id_user_id_or_59e32cebd1" FOREIGN KEY ("charging_session_id", "user_id", "organization_id") REFERENCES "charging_sessions"("id", "user_id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "payment_intents" ADD CONSTRAINT "fk_payment_intents_reservation_id_user_id_organiz_2751c5401c" FOREIGN KEY ("reservation_id", "user_id", "organization_id") REFERENCES "reservations"("id", "user_id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "payment_intents" ADD CONSTRAINT "fk_payment_intents_wallet_id_user_id_currency_wallets" FOREIGN KEY ("wallet_id", "user_id", "currency") REFERENCES "wallets"("id", "user_id", "currency") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "payment_intents" ADD CONSTRAINT "fk_payment_intents_organization_id_organizations" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "payment_intents" ADD CONSTRAINT "fk_payment_intents_user_id_users" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "fk_payments_payment_intent_id_user_id_currency_pa_9ea5695c65" FOREIGN KEY ("payment_intent_id", "user_id", "currency") REFERENCES "payment_intents"("id", "user_id", "currency") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "fk_payments_payment_method_id_user_id_payment_methods" FOREIGN KEY ("payment_method_id", "user_id") REFERENCES "payment_methods"("id", "user_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "fk_payments_user_id_users" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "fk_refunds_payment_id_currency_payments" FOREIGN KEY ("payment_id", "currency") REFERENCES "payments"("id", "currency") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "tariffs" ADD CONSTRAINT "fk_tariffs_organization_id_organizations" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "tariff_elements" ADD CONSTRAINT "fk_tariff_elements_tariff_id_tariffs" FOREIGN KEY ("tariff_id") REFERENCES "tariffs"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "tariff_price_components" ADD CONSTRAINT "fk_tariff_price_components_tariff_element_id_tariff_elements" FOREIGN KEY ("tariff_element_id") REFERENCES "tariff_elements"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "tariff_assignments" ADD CONSTRAINT "fk_tariff_assignments_connector_id_organization_i_b97371e455" FOREIGN KEY ("connector_id", "organization_id") REFERENCES "connectors"("id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "tariff_assignments" ADD CONSTRAINT "fk_tariff_assignments_evse_id_organization_id_evses" FOREIGN KEY ("evse_id", "organization_id") REFERENCES "evses"("id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "tariff_assignments" ADD CONSTRAINT "fk_tariff_assignments_station_id_organization_id_stations" FOREIGN KEY ("station_id", "organization_id") REFERENCES "stations"("id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "tariff_assignments" ADD CONSTRAINT "fk_tariff_assignments_tariff_id_organization_id_tariffs" FOREIGN KEY ("tariff_id", "organization_id") REFERENCES "tariffs"("id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "tax_rules" ADD CONSTRAINT "fk_tax_rules_organization_id_organizations" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "reservation_policies" ADD CONSTRAINT "fk_reservation_policies_organization_id_organizations" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "reservations" ADD CONSTRAINT "fk_reservations_connector_id_evse_id_charging_dev_969fdf5463" FOREIGN KEY ("connector_id", "evse_id", "charging_device_id", "station_id", "organization_id") REFERENCES "connectors"("id", "evse_id", "charging_device_id", "station_id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "reservations" ADD CONSTRAINT "fk_reservations_evse_id_charging_device_id_statio_b3bf90f74a" FOREIGN KEY ("evse_id", "charging_device_id", "station_id", "organization_id") REFERENCES "evses"("id", "charging_device_id", "station_id", "organization_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "reservations" ADD CONSTRAINT "fk_reservations_vehicle_id_user_id_vehicles" FOREIGN KEY ("vehicle_id", "user_id") REFERENCES "vehicles"("id", "user_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "reservations" ADD CONSTRAINT "fk_reservations_user_id_users" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "reservation_events" ADD CONSTRAINT "fk_reservation_events_reservation_id_reservations" FOREIGN KEY ("reservation_id") REFERENCES "reservations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "stations" ADD CONSTRAINT "fk_stations_organization_id_organizations" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "station_operating_hours" ADD CONSTRAINT "fk_station_operating_hours_station_id_stations" FOREIGN KEY ("station_id") REFERENCES "stations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "station_closures" ADD CONSTRAINT "fk_station_closures_station_id_stations" FOREIGN KEY ("station_id") REFERENCES "stations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "station_closures" ADD CONSTRAINT "fk_station_closures_created_by_user_id_users" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "station_amenities" ADD CONSTRAINT "fk_station_amenities_amenity_id_amenities" FOREIGN KEY ("amenity_id") REFERENCES "amenities"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "station_amenities" ADD CONSTRAINT "fk_station_amenities_station_id_stations" FOREIGN KEY ("station_id") REFERENCES "stations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "station_media" ADD CONSTRAINT "fk_station_media_station_id_stations" FOREIGN KEY ("station_id") REFERENCES "stations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "auth_identities" ADD CONSTRAINT "fk_auth_identities_user_id_users" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "otp_challenges" ADD CONSTRAINT "fk_otp_challenges_user_id_users" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "user_sessions" ADD CONSTRAINT "fk_user_sessions_user_id_users" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "vehicles" ADD CONSTRAINT "fk_vehicles_user_id_users" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "vehicle_connectors" ADD CONSTRAINT "fk_vehicle_connectors_vehicle_id_vehicles" FOREIGN KEY ("vehicle_id") REFERENCES "vehicles"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "wallets" ADD CONSTRAINT "fk_wallets_user_id_users" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "fk_wallet_transactions_refund_payment_id_user_id__d3fa6430c0" FOREIGN KEY ("refund_payment_id", "user_id", "currency") REFERENCES "payments"("id", "user_id", "currency") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "fk_wallet_transactions_topup_payment_id_user_id_c_1e119ff15d" FOREIGN KEY ("topup_payment_id", "user_id", "currency") REFERENCES "payments"("id", "user_id", "currency") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "fk_wallet_transactions_wallet_id_user_id_currency_wallets" FOREIGN KEY ("wallet_id", "user_id", "currency") REFERENCES "wallets"("id", "user_id", "currency") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "fk_wallet_transactions_charging_session_id_user_i_e98a09b856" FOREIGN KEY ("charging_session_id", "user_id") REFERENCES "charging_sessions"("id", "user_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "fk_wallet_transactions_reservation_id_user_id_reservations" FOREIGN KEY ("reservation_id", "user_id") REFERENCES "reservations"("id", "user_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "fk_wallet_transactions_reverses_transaction_id_wa_7baf52e25e" FOREIGN KEY ("reverses_transaction_id", "wallet_id") REFERENCES "wallet_transactions"("id", "wallet_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "financial_ledger_entries" ADD CONSTRAINT "fk_financial_ledger_entries_organization_id_organizations" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "financial_ledger_entries" ADD CONSTRAINT "fk_financial_ledger_entries_payment_id_payments" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "financial_ledger_entries" ADD CONSTRAINT "fk_financial_ledger_entries_user_id_users" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "financial_ledger_entries" ADD CONSTRAINT "fk_financial_ledger_entries_wallet_transaction_id_b633427432" FOREIGN KEY ("wallet_transaction_id") REFERENCES "wallet_transactions"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;


-- Status, money, time, and ownership checks.
ALTER TABLE users ADD CONSTRAINT users_login_contact_ck CHECK (email IS NOT NULL OR phone_e164 IS NOT NULL);
ALTER TABLE users ADD CONSTRAINT users_status_ck CHECK (status IN ('ACTIVE','SUSPENDED','CLOSED'));
ALTER TABLE otp_challenges ADD CONSTRAINT otp_attempts_ck CHECK (attempts >= 0 AND max_attempts > 0 AND attempts <= max_attempts);
ALTER TABLE organizations ADD CONSTRAINT organizations_status_ck CHECK (status IN ('PENDING','ACTIVE','SUSPENDED','CLOSED'));
ALTER TABLE roles ADD CONSTRAINT roles_scope_ck CHECK ((scope = 'PLATFORM' AND organization_id IS NULL) OR (scope = 'ORGANIZATION' AND organization_id IS NOT NULL));
ALTER TABLE user_platform_roles ADD CONSTRAINT platform_role_scope_ck CHECK (role_scope = 'PLATFORM');
ALTER TABLE organization_members ADD CONSTRAINT member_status_ck CHECK (status IN ('INVITED','ACTIVE','SUSPENDED','REVOKED'));
ALTER TABLE organization_members ADD CONSTRAINT member_access_scope_ck CHECK (access_scope IN ('ALL_STATIONS','ASSIGNED_STATIONS'));
ALTER TABLE organization_invitations ADD CONSTRAINT invitation_destination_ck CHECK (num_nonnulls(email,phone_e164) = 1);
ALTER TABLE vehicles ADD CONSTRAINT vehicle_battery_ck CHECK (battery_capacity_kwh IS NULL OR battery_capacity_kwh > 0);
ALTER TABLE vehicle_connectors ADD CONSTRAINT vehicle_connector_type_ck CHECK (charging_type IN ('AC','DC'));
ALTER TABLE stations ADD CONSTRAINT station_latitude_ck CHECK (latitude BETWEEN -90 AND 90);
ALTER TABLE stations ADD CONSTRAINT station_longitude_ck CHECK (longitude BETWEEN -180 AND 180);
ALTER TABLE stations ADD CONSTRAINT station_status_ck CHECK (status IN ('DRAFT','ACTIVE','INACTIVE','MAINTENANCE'));
ALTER TABLE stations ADD CONSTRAINT station_opening_type_ck CHECK (opening_type IN ('24_HOURS','SCHEDULED','APPOINTMENT'));
ALTER TABLE station_operating_hours ADD CONSTRAINT operating_day_ck CHECK (day_of_week BETWEEN 1 AND 7);
ALTER TABLE station_operating_hours ADD CONSTRAINT operating_validity_ck CHECK (valid_from IS NULL OR valid_until IS NULL OR valid_until >= valid_from);
ALTER TABLE station_operating_hours ADD CONSTRAINT operating_time_ck CHECK ((is_closed AND opens_at IS NULL AND closes_at IS NULL) OR (NOT is_closed AND opens_at IS NOT NULL AND closes_at IS NOT NULL AND opens_at <> closes_at));
ALTER TABLE station_closures ADD CONSTRAINT closure_range_ck CHECK (ends_at > starts_at);
ALTER TABLE charging_devices ADD CONSTRAINT device_protocol_ck CHECK (protocol = 'OCPP' AND protocol_version IN ('1.6J','2.0.1'));
ALTER TABLE charging_devices ADD CONSTRAINT device_connection_ck CHECK (connection_status IN ('CONNECTED','DISCONNECTED','UNKNOWN'));
ALTER TABLE connectors ADD CONSTRAINT connector_number_ck CHECK (connector_number > 0);
ALTER TABLE connectors ADD CONSTRAINT connector_power_type_ck CHECK (power_type IN ('AC_1_PHASE','AC_3_PHASE','DC'));
ALTER TABLE connectors ADD CONSTRAINT connector_power_ck CHECK (max_power_kw IS NULL OR max_power_kw > 0);
ALTER TABLE connectors ADD CONSTRAINT connector_status_ck CHECK (current_status IN ('AVAILABLE','PREPARING','CHARGING','SUSPENDED_EV','SUSPENDED_EVSE','FINISHING','RESERVED','UNAVAILABLE','FAULTED','UNKNOWN'));
ALTER TABLE evses ADD CONSTRAINT evse_status_ck CHECK (status IN ('AVAILABLE','PREPARING','CHARGING','SUSPENDED_EV','SUSPENDED_EVSE','FINISHING','RESERVED','UNAVAILABLE','FAULTED','UNKNOWN'));
ALTER TABLE charging_tokens ADD CONSTRAINT charging_token_type_ck CHECK (token_type IN ('APP','RFID','OTHER'));
ALTER TABLE qr_codes ADD CONSTRAINT qr_hierarchy_ck CHECK (connector_id IS NULL OR evse_id IS NOT NULL);
ALTER TABLE tariffs ADD CONSTRAINT tariff_range_ck CHECK (valid_from IS NULL OR valid_to IS NULL OR valid_to > valid_from);
ALTER TABLE tariff_price_components ADD CONSTRAINT price_component_ck CHECK (component_type IN ('ENERGY','TIME','FLAT','PARKING') AND price_per_unit >= 0 AND step_size > 0);
ALTER TABLE tariff_assignments ADD CONSTRAINT tariff_target_ck CHECK (num_nonnulls(station_id,evse_id,connector_id) = 1);
ALTER TABLE tariff_assignments ADD CONSTRAINT tariff_assignment_range_ck CHECK (valid_from IS NULL OR valid_to IS NULL OR valid_to > valid_from);
ALTER TABLE tax_rules ADD CONSTRAINT tax_rate_ck CHECK (rate >= 0 AND (valid_from IS NULL OR valid_to IS NULL OR valid_to > valid_from));
ALTER TABLE charging_sessions ADD CONSTRAINT charging_status_ck CHECK (status IN ('PENDING','START_REQUESTED','CHARGING','STOP_REQUESTED','COMPLETED','FAILED','CANCELLED'));
ALTER TABLE charging_sessions ADD CONSTRAINT charging_meters_ck CHECK (energy_kwh IS NULL OR energy_kwh >= 0);
ALTER TABLE charging_sessions ADD CONSTRAINT charging_duration_ck CHECK (duration_seconds IS NULL OR duration_seconds >= 0);
ALTER TABLE charging_sessions ADD CONSTRAINT charging_time_ck CHECK (started_at IS NULL OR stopped_at IS NULL OR stopped_at >= started_at);
ALTER TABLE reservation_policies ADD CONSTRAINT reservation_policy_values_ck CHECK (max_duration_minutes > 0 AND max_advance_days >= 0 AND grace_period_minutes >= 0 AND cancellation_cutoff_minutes >= 0 AND reservation_fee >= 0);
ALTER TABLE reservations ADD CONSTRAINT reservation_range_ck CHECK (ends_at > starts_at);
ALTER TABLE reservations ADD CONSTRAINT reservation_status_ck CHECK (status IN ('PENDING','CONFIRMED','ACTIVE','COMPLETED','CANCELLED','EXPIRED','NO_SHOW'));
ALTER TABLE reservations ADD CONSTRAINT reservation_fee_ck CHECK (reservation_fee >= 0);
ALTER TABLE payment_methods ADD CONSTRAINT payment_method_type_ck CHECK (method_type IN ('UPI','CARD','NETBANKING','OTHER'));
ALTER TABLE payment_intents ADD CONSTRAINT payment_intent_amount_ck CHECK (amount > 0);
ALTER TABLE payment_intents ADD CONSTRAINT payment_intent_purpose_ck CHECK (
 (purpose='CHARGING' AND charging_session_id IS NOT NULL AND reservation_id IS NULL AND wallet_id IS NULL AND organization_id IS NOT NULL)
 OR (purpose='RESERVATION' AND reservation_id IS NOT NULL AND charging_session_id IS NULL AND wallet_id IS NULL AND organization_id IS NOT NULL)
 OR (purpose='WALLET_TOPUP' AND wallet_id IS NOT NULL AND charging_session_id IS NULL AND reservation_id IS NULL AND organization_id IS NULL));
ALTER TABLE payments ADD CONSTRAINT payment_amounts_ck CHECK ((amount_authorized IS NULL OR amount_authorized >= 0) AND amount_captured >= 0);
ALTER TABLE payments ADD CONSTRAINT payment_status_ck CHECK (status IN ('PENDING','REQUIRES_ACTION','AUTHORIZED','CAPTURED','FAILED','PARTIALLY_REFUNDED','REFUNDED'));
ALTER TABLE refunds ADD CONSTRAINT refund_amount_ck CHECK (amount > 0);
ALTER TABLE refunds ADD CONSTRAINT refund_status_ck CHECK (status IN ('PENDING','PROCESSING','SUCCEEDED','FAILED'));
ALTER TABLE wallets ADD CONSTRAINT wallet_balance_ck CHECK (balance_cached >= 0 AND version >= 0);
ALTER TABLE wallet_transactions ADD CONSTRAINT wallet_amount_ck CHECK (amount > 0 AND direction IN ('CREDIT','DEBIT'));
ALTER TABLE wallet_transactions ADD CONSTRAINT wallet_purpose_ck CHECK (status <> 'POSTED' OR num_nonnulls(charging_session_id,reservation_id,topup_payment_id,refund_payment_id,reverses_transaction_id)=1);
ALTER TABLE wallet_transactions ADD CONSTRAINT wallet_transaction_status_ck CHECK (status IN ('PENDING','POSTED','REVERSED','FAILED'));
ALTER TABLE financial_ledger_entries ADD CONSTRAINT ledger_entry_amount_ck CHECK ((debit_amount > 0 AND credit_amount = 0) OR (credit_amount > 0 AND debit_amount = 0));
ALTER TABLE financial_ledger_entries ADD CONSTRAINT ledger_source_ck CHECK (wallet_transaction_id IS NOT NULL OR payment_id IS NOT NULL);
ALTER TABLE invoices ADD CONSTRAINT invoice_source_ck CHECK (num_nonnulls(charging_session_id,reservation_id) = 1);
ALTER TABLE invoices ADD CONSTRAINT invoice_amounts_ck CHECK (subtotal >= 0 AND tax_total >= 0 AND discount_total >= 0 AND grand_total >= 0);
ALTER TABLE invoices ADD CONSTRAINT invoice_status_ck CHECK (status IN ('DRAFT','ISSUED','PARTIALLY_PAID','PAID','VOID','CREDITED'));
ALTER TABLE invoice_items ADD CONSTRAINT invoice_item_amounts_ck CHECK (quantity >= 0 AND tax_amount >= 0 AND line_total >= 0);
ALTER TABLE invoice_settlements ADD CONSTRAINT invoice_settlement_source_ck CHECK (num_nonnulls(payment_id,wallet_transaction_id)=1 AND amount_applied > 0);
ALTER TABLE credit_notes ADD CONSTRAINT credit_note_amount_ck CHECK (amount > 0);
ALTER TABLE station_reviews ADD CONSTRAINT review_rating_ck CHECK (rating BETWEEN 1 AND 5);
ALTER TABLE coupons ADD CONSTRAINT coupon_values_ck CHECK (discount_value > 0 AND valid_until > valid_from AND (total_redemption_limit IS NULL OR total_redemption_limit > 0) AND (per_user_limit IS NULL OR per_user_limit > 0));
ALTER TABLE coupon_redemptions ADD CONSTRAINT coupon_redemption_source_ck CHECK (num_nonnulls(charging_session_id,reservation_id)=1 AND discount_amount >= 0);
ALTER TABLE support_tickets ADD CONSTRAINT ticket_ownership_ck CHECK ((station_id IS NULL AND charging_session_id IS NULL) OR organization_id IS NOT NULL);

-- Partial uniqueness, freshness query paths, and spatial indexes.
CREATE UNIQUE INDEX users_email_uq ON users(email) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX roles_platform_key_uq ON roles(key) WHERE scope='PLATFORM';
CREATE UNIQUE INDEX roles_org_key_uq ON roles(organization_id,key) WHERE scope='ORGANIZATION';
CREATE UNIQUE INDEX organizations_registration_uq ON organizations(country_code,registration_number) WHERE registration_number IS NOT NULL;
CREATE UNIQUE INDEX vehicles_default_uq ON vehicles(user_id) WHERE is_default AND status='ACTIVE';
CREATE UNIQUE INDEX devices_serial_uq ON charging_devices(organization_id,serial_number) WHERE serial_number IS NOT NULL;
CREATE UNIQUE INDEX sessions_protocol_transaction_uq ON charging_sessions(charging_device_id,protocol_transaction_id) WHERE protocol_transaction_id IS NOT NULL;
CREATE UNIQUE INDEX sessions_active_evse_uq ON charging_sessions(evse_id) WHERE status IN ('PENDING','START_REQUESTED','CHARGING','STOP_REQUESTED');
CREATE UNIQUE INDEX sessions_reservation_uq ON charging_sessions(reservation_id) WHERE reservation_id IS NOT NULL;
CREATE UNIQUE INDEX meter_source_uq ON meter_values(charging_device_id,source_message_key,measurand,phase,measured_at) NULLS NOT DISTINCT WHERE source_message_key IS NOT NULL;
CREATE UNIQUE INDEX payments_provider_id_uq ON payments(provider,provider_payment_id) WHERE provider_payment_id IS NOT NULL;
CREATE UNIQUE INDEX refunds_provider_id_uq ON refunds(provider,provider_refund_id) WHERE provider_refund_id IS NOT NULL;
CREATE UNIQUE INDEX invoices_session_uq ON invoices(charging_session_id) WHERE charging_session_id IS NOT NULL;
CREATE UNIQUE INDEX invoices_reservation_uq ON invoices(reservation_id) WHERE reservation_id IS NOT NULL;
CREATE UNIQUE INDEX invoice_settlements_payment_uq ON invoice_settlements(payment_id) WHERE payment_id IS NOT NULL;
CREATE UNIQUE INDEX invoice_settlements_wallet_uq ON invoice_settlements(wallet_transaction_id) WHERE wallet_transaction_id IS NOT NULL;
CREATE INDEX outbox_unpublished_ix ON outbox_events(occurred_at) WHERE published_at IS NULL;

-- Time-range exclusion constraints; btree_gist is enabled above.
ALTER TABLE reservations ADD CONSTRAINT reservations_no_overlap EXCLUDE USING GIST (evse_id WITH =, tstzrange(starts_at,ends_at,'[)') WITH &&) WHERE (status IN ('CONFIRMED','ACTIVE'));
ALTER TABLE station_operating_hours ADD CONSTRAINT station_hours_no_overlap EXCLUDE USING GIST (station_id WITH =, day_of_week WITH =, daterange(COALESCE(valid_from,'-infinity'::date),COALESCE(valid_until + 1,'infinity'::date),'[)') WITH &&);
ALTER TABLE tariff_assignments ADD CONSTRAINT tariff_station_no_overlap EXCLUDE USING GIST (station_id WITH =, priority WITH =, tstzrange(COALESCE(valid_from,'-infinity'::timestamptz),COALESCE(valid_to,'infinity'::timestamptz),'[)') WITH &&) WHERE (station_id IS NOT NULL);
ALTER TABLE tariff_assignments ADD CONSTRAINT tariff_evse_no_overlap EXCLUDE USING GIST (evse_id WITH =, priority WITH =, tstzrange(COALESCE(valid_from,'-infinity'::timestamptz),COALESCE(valid_to,'infinity'::timestamptz),'[)') WITH &&) WHERE (evse_id IS NOT NULL);
ALTER TABLE tariff_assignments ADD CONSTRAINT tariff_connector_no_overlap EXCLUDE USING GIST (connector_id WITH =, priority WITH =, tstzrange(COALESCE(valid_from,'-infinity'::timestamptz),COALESCE(valid_to,'infinity'::timestamptz),'[)') WITH &&) WHERE (connector_id IS NOT NULL);


-- Posted financial evidence cannot be rewritten; groups must balance at commit.
CREATE FUNCTION ev_ledger_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'posted ledger entries are immutable';
END $$;
CREATE TRIGGER ledger_immutable BEFORE UPDATE OR DELETE ON financial_ledger_entries
FOR EACH ROW EXECUTE FUNCTION ev_ledger_immutable();

CREATE FUNCTION ev_ledger_balance_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE total NUMERIC(20,6);
BEGIN
  SELECT COALESCE(SUM(debit_amount-credit_amount),0) INTO total
  FROM financial_ledger_entries
  WHERE transaction_group_id=NEW.transaction_group_id AND currency=NEW.currency;
  IF total <> 0 THEN
    RAISE EXCEPTION 'unbalanced ledger group % in %', NEW.transaction_group_id, NEW.currency;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER ledger_group_balanced AFTER INSERT ON financial_ledger_entries
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ev_ledger_balance_check();

-- Posting a wallet movement locks and updates its wallet in the same transaction.
CREATE FUNCTION ev_wallet_post() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE delta NUMERIC(20,6);
BEGIN
  IF TG_OP='UPDATE' AND OLD.status='POSTED' THEN
    RAISE EXCEPTION 'posted wallet transactions are immutable';
  END IF;
  IF NEW.status='POSTED' AND (TG_OP='INSERT' OR OLD.status <> 'POSTED') THEN
    delta := CASE WHEN NEW.direction='CREDIT' THEN NEW.amount ELSE -NEW.amount END;
    UPDATE wallets SET balance_cached=balance_cached+delta, version=version+1, updated_at=now()
    WHERE id=NEW.wallet_id AND balance_cached+delta>=0;
    IF NOT FOUND THEN RAISE EXCEPTION 'wallet unavailable or insufficient balance'; END IF;
    NEW.posted_at := COALESCE(NEW.posted_at,now());
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER wallet_post BEFORE INSERT OR UPDATE ON wallet_transactions
FOR EACH ROW EXECUTE FUNCTION ev_wallet_post();
CREATE FUNCTION ev_wallet_delete_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status='POSTED' THEN RAISE EXCEPTION 'posted wallet transactions are immutable'; END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER wallet_delete_guard BEFORE DELETE ON wallet_transactions
FOR EACH ROW EXECUTE FUNCTION ev_wallet_delete_guard();

-- Every invoice allocation uses one settled source belonging to the same customer,
-- currency, organization, and charge. Row locks serialize concurrent allocations.
CREATE FUNCTION ev_invoice_settlement_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE inv invoices%ROWTYPE;
DECLARE source_amount NUMERIC(20,6);
DECLARE used_amount NUMERIC(20,6);
DECLARE source_state TEXT;
DECLARE source_direction TEXT;
DECLARE source_org UUID;
DECLARE source_session UUID;
DECLARE source_reservation UUID;
BEGIN
  SELECT * INTO inv FROM invoices WHERE id=NEW.invoice_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'invoice not found'; END IF;
  IF inv.user_id<>NEW.user_id OR inv.currency<>NEW.currency THEN
    RAISE EXCEPTION 'invoice owner or currency mismatch';
  END IF;
  IF NEW.payment_id IS NOT NULL THEN
    SELECT p.amount_captured,p.status,pi.organization_id,pi.charging_session_id,pi.reservation_id
    INTO source_amount,source_state,source_org,source_session,source_reservation
    FROM payments p JOIN payment_intents pi ON pi.id=p.payment_intent_id
    WHERE p.id=NEW.payment_id FOR UPDATE OF p;
    IF source_state NOT IN ('CAPTURED','PARTIALLY_REFUNDED') THEN
      RAISE EXCEPTION 'provider payment is not captured';
    END IF;
    IF source_org IS DISTINCT FROM inv.organization_id OR source_session IS DISTINCT FROM inv.charging_session_id
       OR source_reservation IS DISTINCT FROM inv.reservation_id THEN
      RAISE EXCEPTION 'provider payment purpose mismatch';
    END IF;
  ELSE
    SELECT amount,status,direction,charging_session_id,reservation_id
    INTO source_amount,source_state,source_direction,source_session,source_reservation
    FROM wallet_transactions WHERE id=NEW.wallet_transaction_id FOR UPDATE;
    IF source_state<>'POSTED' OR source_direction<>'DEBIT' THEN
      RAISE EXCEPTION 'wallet movement is not a posted debit';
    END IF;
    IF source_session IS DISTINCT FROM inv.charging_session_id OR source_reservation IS DISTINCT FROM inv.reservation_id THEN
      RAISE EXCEPTION 'wallet debit purpose mismatch';
    END IF;
  END IF;
  IF NEW.amount_applied>source_amount THEN RAISE EXCEPTION 'source amount exceeded'; END IF;
  SELECT COALESCE(SUM(amount_applied),0) INTO used_amount FROM invoice_settlements WHERE invoice_id=NEW.invoice_id;
  IF used_amount+NEW.amount_applied>inv.grand_total THEN RAISE EXCEPTION 'invoice amount exceeded'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoice_settlement_check BEFORE INSERT ON invoice_settlements
FOR EACH ROW EXECUTE FUNCTION ev_invoice_settlement_check();
CREATE FUNCTION ev_settlement_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'posted invoice settlements are immutable';
END $$;
CREATE TRIGGER invoice_settlement_immutable BEFORE UPDATE OR DELETE ON invoice_settlements
FOR EACH ROW EXECUTE FUNCTION ev_settlement_immutable();

-- Refund totals are serialized against the captured provider payment.
CREATE FUNCTION ev_refund_cap_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE captured NUMERIC(20,6);
DECLARE refunded NUMERIC(20,6);
DECLARE pay_currency CHAR(3);
BEGIN
  IF NEW.status <> 'SUCCEEDED' THEN RETURN NEW; END IF;
  SELECT amount_captured,currency INTO captured,pay_currency FROM payments WHERE id=NEW.payment_id FOR UPDATE;
  IF pay_currency<>NEW.currency THEN RAISE EXCEPTION 'refund currency mismatch'; END IF;
  SELECT COALESCE(SUM(amount),0) INTO refunded FROM refunds
  WHERE payment_id=NEW.payment_id AND status='SUCCEEDED' AND id<>NEW.id;
  IF refunded+NEW.amount>captured THEN RAISE EXCEPTION 'refund exceeds captured payment'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER refund_cap_check BEFORE INSERT OR UPDATE OF status,amount ON refunds
FOR EACH ROW EXECUTE FUNCTION ev_refund_cap_check();

-- Critical issued documents and meter evidence are append-only in ordinary writes.
CREATE FUNCTION ev_reject_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '% records are immutable', TG_TABLE_NAME; END $$;
CREATE TRIGGER meter_immutable BEFORE UPDATE OR DELETE ON meter_values FOR EACH ROW EXECUTE FUNCTION ev_reject_change();
CREATE TRIGGER session_event_immutable BEFORE UPDATE OR DELETE ON charging_session_events FOR EACH ROW EXECUTE FUNCTION ev_reject_change();
CREATE TRIGGER reservation_event_immutable BEFORE UPDATE OR DELETE ON reservation_events FOR EACH ROW EXECUTE FUNCTION ev_reject_change();
CREATE TRIGGER audit_immutable BEFORE UPDATE OR DELETE ON audit_logs FOR EACH ROW EXECUTE FUNCTION ev_reject_change();


-- Tenant RLS. Application context must be set transaction-locally after authorization.
ALTER TABLE "financial_ledger_entries" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "financial_ledger_entries_select" ON "financial_ledger_entries" FOR SELECT USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid) OR ("user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid));
CREATE POLICY "financial_ledger_entries_insert" ON "financial_ledger_entries" FOR INSERT WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "financial_ledger_entries_update" ON "financial_ledger_entries" FOR UPDATE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "financial_ledger_entries_delete" ON "financial_ledger_entries" FOR DELETE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
ALTER TABLE "audit_logs" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "audit_logs_select" ON "audit_logs" FOR SELECT USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "audit_logs_insert" ON "audit_logs" FOR INSERT WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "audit_logs_update" ON "audit_logs" FOR UPDATE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "audit_logs_delete" ON "audit_logs" FOR DELETE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
ALTER TABLE "reservation_policies" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "reservation_policies_select" ON "reservation_policies" FOR SELECT USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "reservation_policies_insert" ON "reservation_policies" FOR INSERT WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "reservation_policies_update" ON "reservation_policies" FOR UPDATE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "reservation_policies_delete" ON "reservation_policies" FOR DELETE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
ALTER TABLE "reservations" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "reservations_select" ON "reservations" FOR SELECT USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid) OR ("user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid));
CREATE POLICY "reservations_insert" ON "reservations" FOR INSERT WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "reservations_update" ON "reservations" FOR UPDATE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "reservations_delete" ON "reservations" FOR DELETE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
ALTER TABLE "tariffs" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tariffs_select" ON "tariffs" FOR SELECT USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "tariffs_insert" ON "tariffs" FOR INSERT WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "tariffs_update" ON "tariffs" FOR UPDATE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "tariffs_delete" ON "tariffs" FOR DELETE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY tariffs_public_read ON tariffs FOR SELECT USING (is_public AND status='ACTIVE');
ALTER TABLE "tariff_assignments" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tariff_assignments_select" ON "tariff_assignments" FOR SELECT USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "tariff_assignments_insert" ON "tariff_assignments" FOR INSERT WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "tariff_assignments_update" ON "tariff_assignments" FOR UPDATE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "tariff_assignments_delete" ON "tariff_assignments" FOR DELETE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
ALTER TABLE "tax_rules" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tax_rules_select" ON "tax_rules" FOR SELECT USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "tax_rules_insert" ON "tax_rules" FOR INSERT WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "tax_rules_update" ON "tax_rules" FOR UPDATE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "tax_rules_delete" ON "tax_rules" FOR DELETE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
ALTER TABLE "qr_codes" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "qr_codes_select" ON "qr_codes" FOR SELECT USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "qr_codes_insert" ON "qr_codes" FOR INSERT WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "qr_codes_update" ON "qr_codes" FOR UPDATE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "qr_codes_delete" ON "qr_codes" FOR DELETE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
ALTER TABLE "charging_authorizations" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "charging_authorizations_select" ON "charging_authorizations" FOR SELECT USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid) OR ("user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid));
CREATE POLICY "charging_authorizations_insert" ON "charging_authorizations" FOR INSERT WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "charging_authorizations_update" ON "charging_authorizations" FOR UPDATE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "charging_authorizations_delete" ON "charging_authorizations" FOR DELETE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
ALTER TABLE "charging_sessions" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "charging_sessions_select" ON "charging_sessions" FOR SELECT USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid) OR ("user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid));
CREATE POLICY "charging_sessions_insert" ON "charging_sessions" FOR INSERT WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "charging_sessions_update" ON "charging_sessions" FOR UPDATE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "charging_sessions_delete" ON "charging_sessions" FOR DELETE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
ALTER TABLE "session_tariff_snapshots" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "session_tariff_snapshots_select" ON "session_tariff_snapshots" FOR SELECT USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "session_tariff_snapshots_insert" ON "session_tariff_snapshots" FOR INSERT WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "session_tariff_snapshots_update" ON "session_tariff_snapshots" FOR UPDATE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "session_tariff_snapshots_delete" ON "session_tariff_snapshots" FOR DELETE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
ALTER TABLE "meter_values" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "meter_values_select" ON "meter_values" FOR SELECT USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "meter_values_insert" ON "meter_values" FOR INSERT WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "meter_values_update" ON "meter_values" FOR UPDATE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "meter_values_delete" ON "meter_values" FOR DELETE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
ALTER TABLE "charging_session_events" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "charging_session_events_select" ON "charging_session_events" FOR SELECT USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "charging_session_events_insert" ON "charging_session_events" FOR INSERT WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "charging_session_events_update" ON "charging_session_events" FOR UPDATE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "charging_session_events_delete" ON "charging_session_events" FOR DELETE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
ALTER TABLE "invoices" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "invoices_select" ON "invoices" FOR SELECT USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid) OR ("user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid));
CREATE POLICY "invoices_insert" ON "invoices" FOR INSERT WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "invoices_update" ON "invoices" FOR UPDATE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "invoices_delete" ON "invoices" FOR DELETE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
ALTER TABLE "stations" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "stations_select" ON "stations" FOR SELECT USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "stations_insert" ON "stations" FOR INSERT WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "stations_update" ON "stations" FOR UPDATE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "stations_delete" ON "stations" FOR DELETE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY stations_public_read ON stations FOR SELECT USING (is_public AND status='ACTIVE');
ALTER TABLE "charging_devices" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "charging_devices_select" ON "charging_devices" FOR SELECT USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "charging_devices_insert" ON "charging_devices" FOR INSERT WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "charging_devices_update" ON "charging_devices" FOR UPDATE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "charging_devices_delete" ON "charging_devices" FOR DELETE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY charging_devices_public_read ON "charging_devices" FOR SELECT USING (EXISTS (SELECT 1 FROM stations s WHERE s.id="charging_devices".station_id AND s.is_public AND s.status='ACTIVE'));
ALTER TABLE "evses" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "evses_select" ON "evses" FOR SELECT USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "evses_insert" ON "evses" FOR INSERT WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "evses_update" ON "evses" FOR UPDATE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "evses_delete" ON "evses" FOR DELETE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY evses_public_read ON "evses" FOR SELECT USING (EXISTS (SELECT 1 FROM stations s WHERE s.id="evses".station_id AND s.is_public AND s.status='ACTIVE'));
ALTER TABLE "connectors" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "connectors_select" ON "connectors" FOR SELECT USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "connectors_insert" ON "connectors" FOR INSERT WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "connectors_update" ON "connectors" FOR UPDATE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "connectors_delete" ON "connectors" FOR DELETE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY connectors_public_read ON "connectors" FOR SELECT USING (EXISTS (SELECT 1 FROM stations s WHERE s.id="connectors".station_id AND s.is_public AND s.status='ACTIVE'));
ALTER TABLE "connector_status_history" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "connector_status_history_select" ON "connector_status_history" FOR SELECT USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "connector_status_history_insert" ON "connector_status_history" FOR INSERT WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "connector_status_history_update" ON "connector_status_history" FOR UPDATE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "connector_status_history_delete" ON "connector_status_history" FOR DELETE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
ALTER TABLE "charger_commands" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "charger_commands_select" ON "charger_commands" FOR SELECT USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "charger_commands_insert" ON "charger_commands" FOR INSERT WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "charger_commands_update" ON "charger_commands" FOR UPDATE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "charger_commands_delete" ON "charger_commands" FOR DELETE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
ALTER TABLE "charger_events" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "charger_events_select" ON "charger_events" FOR SELECT USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "charger_events_insert" ON "charger_events" FOR INSERT WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "charger_events_update" ON "charger_events" FOR UPDATE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "charger_events_delete" ON "charger_events" FOR DELETE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
ALTER TABLE "support_tickets" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "support_tickets_select" ON "support_tickets" FOR SELECT USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid) OR ("user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid));
CREATE POLICY "support_tickets_insert" ON "support_tickets" FOR INSERT WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "support_tickets_update" ON "support_tickets" FOR UPDATE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "support_tickets_delete" ON "support_tickets" FOR DELETE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
ALTER TABLE "coupons" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "coupons_select" ON "coupons" FOR SELECT USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "coupons_insert" ON "coupons" FOR INSERT WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "coupons_update" ON "coupons" FOR UPDATE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "coupons_delete" ON "coupons" FOR DELETE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
ALTER TABLE "coupon_redemptions" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "coupon_redemptions_select" ON "coupon_redemptions" FOR SELECT USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid) OR ("user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid));
CREATE POLICY "coupon_redemptions_insert" ON "coupon_redemptions" FOR INSERT WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "coupon_redemptions_update" ON "coupon_redemptions" FOR UPDATE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "coupon_redemptions_delete" ON "coupon_redemptions" FOR DELETE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
ALTER TABLE "organizations" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "organizations_select" ON "organizations" FOR SELECT USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "organizations_insert" ON "organizations" FOR INSERT WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "organizations_update" ON "organizations" FOR UPDATE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("id" = NULLIF(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "organizations_delete" ON "organizations" FOR DELETE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
ALTER TABLE "organization_settings" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "organization_settings_select" ON "organization_settings" FOR SELECT USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "organization_settings_insert" ON "organization_settings" FOR INSERT WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "organization_settings_update" ON "organization_settings" FOR UPDATE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "organization_settings_delete" ON "organization_settings" FOR DELETE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
ALTER TABLE "roles" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "roles_select" ON "roles" FOR SELECT USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "roles_insert" ON "roles" FOR INSERT WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "roles_update" ON "roles" FOR UPDATE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "roles_delete" ON "roles" FOR DELETE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
ALTER TABLE "organization_members" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "organization_members_select" ON "organization_members" FOR SELECT USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid) OR ("user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid));
CREATE POLICY "organization_members_insert" ON "organization_members" FOR INSERT WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "organization_members_update" ON "organization_members" FOR UPDATE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "organization_members_delete" ON "organization_members" FOR DELETE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
ALTER TABLE "station_staff_assignments" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "station_staff_assignments_select" ON "station_staff_assignments" FOR SELECT USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "station_staff_assignments_insert" ON "station_staff_assignments" FOR INSERT WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "station_staff_assignments_update" ON "station_staff_assignments" FOR UPDATE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "station_staff_assignments_delete" ON "station_staff_assignments" FOR DELETE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
ALTER TABLE "organization_invitations" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "organization_invitations_select" ON "organization_invitations" FOR SELECT USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "organization_invitations_insert" ON "organization_invitations" FOR INSERT WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "organization_invitations_update" ON "organization_invitations" FOR UPDATE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "organization_invitations_delete" ON "organization_invitations" FOR DELETE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
ALTER TABLE "payment_intents" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "payment_intents_select" ON "payment_intents" FOR SELECT USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid) OR ("user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid));
CREATE POLICY "payment_intents_insert" ON "payment_intents" FOR INSERT WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "payment_intents_update" ON "payment_intents" FOR UPDATE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid)) WITH CHECK ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
CREATE POLICY "payment_intents_delete" ON "payment_intents" FOR DELETE USING ((current_setting('app.is_platform_admin', true) = 'true') OR ("organization_id" = NULLIF(current_setting('app.organization_id', true), '')::uuid));
