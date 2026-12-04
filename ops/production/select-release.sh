#!/bin/sh
set -eu

if [ "$(id -u)" -ne 0 ]; then
    echo 'Run as root' >&2
    exit 1
fi
sha=${1:-}
case "$sha" in
    *[!0-9a-f]*|'') echo 'Expected a 40-character commit SHA' >&2; exit 1 ;;
esac
if [ "${#sha}" -ne 40 ]; then
    echo 'Expected a 40-character commit SHA' >&2
    exit 1
fi

release="/opt/ev-charger/releases/$sha"
if [ ! -f "$release/dist/main.js" ] || [ ! -f "$release/package-lock.json" ]; then
    echo 'Release is incomplete' >&2
    exit 1
fi

exec 9>/run/lock/ev-charger-release.lock
flock -n 9 || { echo 'Another release switch is active' >&2; exit 1; }
if systemctl is-active --quiet ev-charger.service; then
    echo 'Stop the active service in an approved no-charging window first' >&2
    exit 1
fi

previous=$(readlink -f /opt/ev-charger/current 2>/dev/null || true)
if [ "$previous" = "$release" ]; then
    echo "Already selected: $sha"
    exit 0
fi
if [ -n "$previous" ] && [ -d "$previous" ]; then
    ln -s "$previous" "/opt/ev-charger/.previous-$$"
    mv -Tf "/opt/ev-charger/.previous-$$" /opt/ev-charger/previous
fi
ln -s "$release" "/opt/ev-charger/.current-$$"
mv -Tf "/opt/ev-charger/.current-$$" /opt/ev-charger/current
echo "Selected release: $sha"
