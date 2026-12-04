# EV Charger VPS operations

Host: `server1.stoshi.net` (`153.79.252.137`). The running application must
always be the exact, verified `origin/main` commit. Production migrations and
data are never changed by these commands.

## Secure runtime configuration

From the owner's Mac Terminal, enter missing values with hidden input:

```sh
ssh -tt -o IdentitiesOnly=yes -i ~/.ssh/ev_vps root@153.79.252.137 /usr/local/sbin/ev-charger-configure-secrets
```

Check names and formats without showing values:

```sh
ssh -o IdentitiesOnly=yes -i ~/.ssh/ev_vps root@153.79.252.137 /usr/local/sbin/ev-charger-configure-secrets --check
```

The runtime file is `/etc/ev-charger/backend.env`, owned by root with mode
`0600`. Keep the migration-owner URL out of it. Preserve the production auth
keys. The OCPP key was generated on this VPS after a read-only Neon check found
zero existing charger commands. The worker stays disabled pending supervised
hardware and billing acceptance.

## Active files

- `/opt/ev-charger/releases/<commit-sha>`: validated release, read-only to the service.
- `/opt/ev-charger/current`: active release symlink.
- `/opt/ev-charger/previous`: prior release symlink after a switch.
- `/etc/systemd/system/ev-charger.service`: single persistent backend process.
- `/etc/nginx/sites-available/ev-charger-http`: ACME and HTTP redirect only.
- `/etc/ev-charger/tls`: restricted certificate copy read by Node.

Ubuntu 24.04 runs Node.js 22 under systemd as `evcharger`. The single NestJS
process serves REST, OCPP WSS, SSE, and the opt-in command worker with direct
Let's Encrypt TLS on port 443. Nginx serves ACME challenges and redirects HTTP
on port 80; it is not an HTTPS reverse proxy. UFW exposes only 22, 80, and 443.
Port 3000 and RPC port 111 are not exposed. The production database remains
the existing Neon `ev_charger` database; no migration command belongs in this
runbook.

## Start and inspect

The deployed service is enabled at boot:

```sh
systemctl enable --now ev-charger.service
systemctl status ev-charger.service --no-pager
journalctl -u ev-charger.service -n 100 --no-pager
curl -fsS https://server1.stoshi.net/api/v1/health/live
curl -fsS https://server1.stoshi.net/api/v1/health/ready
```

The readiness endpoint verifies PostgreSQL and PostGIS. Swagger is enabled at
`https://server1.stoshi.net/api/docs` and its JSON at `/api/docs-json`.
Customer and Super Admin login use the existing application auth flow; the
Resend `onboarding@resend.dev` sender can deliver only to allowed test recipients.
Use `ufw status verbose`,
`fail2ban-client status sshd`, `ss -lnt`, `free -h`, `df -h /`, and
`systemctl list-timers certbot.timer` for host checks. The approved public WSS
path is `wss://server1.stoshi.net/ocpp/<charger-identity>` with subprotocol
`ocpp1.6` or `ocpp2.0.1` and per-device HTTP Basic credentials.

## Deployment and rollback

Fetch and verify the latest `origin/main` through authenticated GitHub access.
Export that exact SHA with `git archive` and transfer it over SSH to the
`evdeploy` account. Extract only into `/opt/ev-charger/releases/<sha>`; never
copy a dirty working tree. Run `npm ci --ignore-scripts`, `npx prisma validate`,
`npm run generate`, `npm run typecheck`, `npm run lint`, `npm run build`, and
the non-mutating unit tests as `evdeploy`. Compare Neon migration names and
checksums read-only before promotion. Do not run migration, seed, or database
integration scripts on production.

Do not interrupt active charging. After operational approval and confirmation
that no charger session needs continuity, stop the service, select the tested
release, and start it:

```sh
systemctl stop ev-charger.service
ev-charger-select-release "$SHA"
systemctl start ev-charger.service
```

Check both health URLs and logs. If the new release fails, repeat the stop,
select, and start sequence with the prior SHA shown by
`basename "$(readlink -f /opt/ev-charger/previous)"`. Rollback does not change database
schema, and the old release must be compatible with the unchanged schema.

## Certificate renewal

`certbot.timer` renews the trusted certificate. The deploy hook copies the new
chain and key into `/etc/ev-charger/tls`, checks and reloads Nginx, then
`try-restart`s the active backend so Node loads the new TLS context. This
briefly disconnects OCPP and SSE clients; clients must reconnect. Check the
served certificate after renewal with:

```sh
openssl s_client -connect server1.stoshi.net:443 -servername server1.stoshi.net </dev/null 2>/dev/null | openssl x509 -noout -dates -subject
```

## Supervised charger onboarding

The four existing demo chargers are uncommissioned and have no Basic Auth
credential records. Do not connect a physical device under a demo identity
without mapping it to the correct station and protocol. Record the device's
actual identity, OCPP version, EVSE IDs, connector numbers and standards,
supported remote command capabilities, and meter fields from the manufacturer.
The WSS URL is `wss://server1.stoshi.net/ocpp/<identity>`; offer exactly
`ocpp1.6` or `ocpp2.0.1` as the WebSocket subprotocol. Use OCPP security
profile 2, HTTP Basic username equal to the path identity, and a unique
16+ character password stored only in `/etc/ev-charger/backend.env` under a
dedicated uppercase key. Never put it in a command argument, URL, or log.
From the owner's Mac Terminal, enter a new device password privately with
`ssh -tt -o IdentitiesOnly=yes -i ~/.ssh/ev_vps root@153.79.252.137
/usr/local/sbin/ev-charger-configure-secrets --set-device-key OCPP_DEVICE_CLIENT_01`.
Check presence with the same command using `--check-device-key` instead of
`--set-device-key`; neither command prints the password. The utility preserves
any existing device password and does not rotate it.

After secure credential entry and a controlled service restart, a Super Admin
can use the documented APIs: `POST /api/v1/admin/chargers` with stationId,
identity, protocolVersion and credentialEnvKey; `POST /api/v1/admin/chargers/:id/evses`
with evseUid and numericId; `POST /api/v1/admin/chargers/:id/connectors` with
evseId, connectorNumber, standard and powerType; and `POST /api/v1/admin/qr`
with stationId and optional evseId/connectorId. Record supported capabilities
through `POST /api/v1/admin/chargers/:id/capabilities` only after device
verification. Commission through `POST /api/v1/admin/chargers/:id/commission`
only after the station and organization are ACTIVE and the credential is live.
All these APIs mutate production data and require approval for the specific
physical device. Inspect exact request schemas at `/api/docs` before use.

Before supervised physical commands, confirm a charger is connected and has
booted, its lease is current, the 32-byte OCPP command key is present, and
`charger_commands` has no PENDING or UNKNOWN recovery backlog. Confirm
reservation and tariff policy, customer wallet/payment arrangements, and
meter evidence capability. With explicit owner approval and no unsafe active
session, set `OCPP_COMMAND_WORKER_ENABLED=true` using a root-only edit of the
environment file, restart `ev-charger.service`, then verify readiness and
`journalctl -u ev-charger.service` reports the fenced worker enabled. Use
`POST /api/v1/charging/sessions/start` and `POST /api/v1/charging/sessions/:id/stop`
only under supervision. Customer SSE is
`GET /api/v1/charging/sessions/:id/live` with the owning Bearer token and
`Accept: text/event-stream`. After the test, confirm persisted meter values,
session summary, invoice and wallet state; never bypass reservation or billing
guards. If the worker must be disabled, set the flag false and restart during
a safe window. The flag is currently false.

## Administrative recovery

Root and `evadmin` have key-only SSH; password and keyboard-interactive SSH
are disabled. Root key access remains until the owner approves revocation.
`evadmin` can log in but does not yet have a working sudo password. Arrange a
private sudo password via an interactive root terminal, verify `sudo -v` over
an `evadmin` login, and only then seek approval to revoke temporary root SSH.
