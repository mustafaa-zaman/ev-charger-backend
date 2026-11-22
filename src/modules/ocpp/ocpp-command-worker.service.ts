NODE_ENV=development
HOST=127.0.0.1
PORT=3000
DATABASE_URL=postgresql://ev_charger_app:change-me@127.0.0.1:55432/ev_charger
MIGRATION_DATABASE_URL=postgresql://postgres:change-me@127.0.0.1:55432/ev_charger
AUTH_SIGNING_KEY_BASE64=
OTP_HASH_KEY_BASE64=
RESEND_API_KEY=
# For Resend test sending only; replace with a verified-domain sender before real launch.
RESEND_FROM_EMAIL=onboarding@resend.dev
RESEND_VERIFIED_DOMAIN=
GOOGLE_CLIENT_IDS=
CORS_ORIGINS=http://localhost:3001,http://localhost:19006
SWAGGER_ENABLED=true
# Set both paths to serve HTTPS/WSS directly. Required for production OCPP upgrades.
# TLS_CERT_PATH=/absolute/path/fullchain.pem
# TLS_KEY_PATH=/absolute/path/privkey.pem

# Optional; required before internally enqueuing remote charger commands.
# Generate 32 random bytes, base64-encode and store in a secure secrets manager.
# Do not use this key for application JWTs or payment secrets.
OCPP_COMMAND_KEY_BASE64=

# Off by default. Requires single-instance long-lived charger gateway hosting,
# a 32-byte OCPP_COMMAND_KEY_BASE64, and operator-approved hardware capabilities.
OCPP_COMMAND_WORKER_ENABLED=false

# Both flags must be explicitly true before enabling OCPP_COMMAND_WORKER_ENABLED.
# They are deployment operator attestations, not automatic hosting checks.
# Use only a persistent long-running WSS service, with one active gateway owner.
OCPP_SINGLE_INSTANCE_GATEWAY_ACK=false
OCPP_PERSISTENT_RUNTIME_ACK=false
