#!/bin/sh
set -eu
: "${RENEWED_LINEAGE:?Certbot must provide RENEWED_LINEAGE}"
case "$RENEWED_LINEAGE" in
  "/etc/letsencrypt/live/server1.stoshi.net") ;;
  *) exit 0 ;;
esac
install -d -m 0750 -o root -g evcharger /etc/ev-charger/tls
install -m 0640 -o root -g evcharger "$RENEWED_LINEAGE/fullchain.pem" /etc/ev-charger/tls/fullchain.pem
install -m 0640 -o root -g evcharger "$RENEWED_LINEAGE/privkey.pem" /etc/ev-charger/tls/privkey.pem
nginx -t
systemctl reload nginx
# Node loads its TLS context at process start. A successful renewal must
# restart the backend to serve the renewed certificate on HTTPS and WSS.
systemctl try-restart ev-charger.service
logger -t ev-charger-cert 'Renewed certificate installed and backend restarted if active'
