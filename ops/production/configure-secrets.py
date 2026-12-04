#!/usr/bin/python3
"""Enter production secrets over an interactive SSH terminal without echoing them."""

import argparse
import base64
import binascii
import getpass
import os
import pathlib
import re
import sys
import tempfile
from urllib.parse import parse_qs, urlsplit

ENV_FILE = pathlib.Path('/etc/ev-charger/backend.env')
REQUIRED = (
    'DATABASE_URL',
    'AUTH_SIGNING_KEY_BASE64',
    'OTP_HASH_KEY_BASE64',
    'RESEND_API_KEY',
)
EMAIL_KEYS = ('RESEND_FROM_EMAIL', 'RESEND_VERIFIED_DOMAIN')


def read_lines():
    return ENV_FILE.read_text(encoding='utf-8').splitlines()


def values(lines):
    result = {}
    for line in lines:
        if '=' in line and re.fullmatch(r'[A-Z][A-Z0-9_]*', line.split('=', 1)[0]):
            key, value = line.split('=', 1)
            result[key] = value
    return result


def validate(key, value, all_values):
    if not value:
        return 'missing'
    if any(char.isspace() for char in value) or any(char in value for char in '\x00\r\n'):
        return 'invalid format'
    if key == 'DATABASE_URL':
        try:
            url = urlsplit(value)
            if url.scheme != 'postgresql' or url.username != 'ev_charger_app':
                return 'must use the ev_charger_app PostgreSQL role'
            if not url.hostname or not url.hostname.endswith('.neon.tech'):
                return 'must use the existing Neon endpoint'
            if parse_qs(url.query).get('sslmode', [''])[0] not in ('require', 'verify-full'):
                return 'must require PostgreSQL TLS'
        except ValueError:
            return 'invalid PostgreSQL URL'
    elif key.endswith('_KEY_BASE64'):
        try:
            if len(base64.b64decode(value, validate=True)) != 32:
                return 'must encode exactly 32 bytes'
        except (ValueError, binascii.Error):
            return 'invalid base64'
    elif key == 'RESEND_FROM_EMAIL':
        if not re.fullmatch(r'[^@]+@[^@]+\.[^@]+', value):
            return 'invalid email sender'
        domain = all_values.get('RESEND_VERIFIED_DOMAIN', '')
        if domain and value.split('@', 1)[1].lower() != domain.lower():
            return 'sender domain differs from RESEND_VERIFIED_DOMAIN'
    elif key == 'RESEND_VERIFIED_DOMAIN':
        if not re.fullmatch(r'(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,63}', value):
            return 'invalid domain'
        sender = all_values.get('RESEND_FROM_EMAIL', '')
        if sender and sender.split('@')[-1].lower() != value.lower():
            return 'domain differs from RESEND_FROM_EMAIL'
    return None


def report(data):
    failures = [(key, validate(key, data.get(key, ''), data))
                for key in REQUIRED + ('OCPP_COMMAND_KEY_BASE64',)]
    email_configured = any(data.get(key) for key in EMAIL_KEYS)
    for key in EMAIL_KEYS:
        failures.append((key, validate(key, data[key], data) if data.get(key)
                         else None if email_configured else 'missing'))
    for key, problem in failures:
        if key in EMAIL_KEYS and not data.get(key) and email_configured:
            print(f'{key}: NOT SET (optional with the other email setting)')
        elif key == 'RESEND_FROM_EMAIL' and data.get(key, '').endswith('@resend.dev') and problem is None:
            print(f'{key}: READY (Resend test sender; delivery restricted)')
        else:
            print(f'{key}: {"READY" if problem is None else problem}')
    if 'MIGRATION_DATABASE_URL' in data:
        print('MIGRATION_DATABASE_URL: forbidden in runtime environment')
        return 1
    return int(any(problem is not None for _, problem in failures))


def save(lines, updates):
    output = []
    written = set()
    for line in lines:
        key = line.split('=', 1)[0] if '=' in line else None
        if key == 'MIGRATION_DATABASE_URL':
            continue
        if key in updates:
            if key not in written:
                output.append(f'{key}={updates[key]}')
                written.add(key)
        else:
            output.append(line)
    for key, value in updates.items():
        if key not in written:
            output.append(f'{key}={value}')
    fd, path = tempfile.mkstemp(prefix='.backend.env.', dir=ENV_FILE.parent)
    try:
        os.fchmod(fd, 0o600)
        os.fchown(fd, 0, 0)
        with os.fdopen(fd, 'w', encoding='utf-8') as stream:
            stream.write('\n'.join(output) + '\n')
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(path, ENV_FILE)
    finally:
        if os.path.exists(path):
            os.unlink(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true', help='validate without displaying values')
    parser.add_argument('--set-device-key', metavar='OCPP_DEVICE_NAME',
                        help='enter a new charger Basic Auth password through hidden input')
    parser.add_argument('--check-device-key', metavar='OCPP_DEVICE_NAME',
                        help='check a charger password without displaying it')
    args = parser.parse_args()
    if args.check and (args.set_device_key or args.check_device_key):
        parser.error('--check cannot be combined with device-key options')
    if args.set_device_key and args.check_device_key:
        parser.error('choose one device-key option')
    if os.geteuid() != 0:
        parser.error('run as root')
    lines = read_lines()
    data = values(lines)
    device_key = args.set_device_key or args.check_device_key
    if device_key:
        if not re.fullmatch(r'OCPP_DEVICE_[A-Z0-9_]{1,80}', device_key):
            parser.error('device key must start OCPP_DEVICE_ and use uppercase letters, digits or underscores')
        if args.check_device_key:
            ready = len(data.get(device_key, '')) >= 16
            print(f'{device_key}: {"READY" if ready else "NOT READY"}')
            return 0 if ready else 1
        if not sys.stdin.isatty():
            parser.error('an interactive terminal is required')
        if data.get(device_key):
            print(f'{device_key}: existing value preserved; rotation requires a separate approved procedure')
            return 0
        entered = getpass.getpass(f'{device_key} (hidden input, 16+ characters): ')
        if len(entered) < 16 or any(char.isspace() for char in entered):
            print(f'{device_key}: invalid length or whitespace; value not saved')
            return 1
        save(lines, {device_key: entered})
        print(f'{device_key}: READY; restart the application in a safe window')
        return 0
    if args.check:
        return report(data)
    if not sys.stdin.isatty():
        parser.error('an interactive terminal is required')
    updates = {}
    for key in REQUIRED + EMAIL_KEYS:
        if data.get(key):
            print(f'{key}: existing value preserved')
            continue
        entered = getpass.getpass(f'{key} (hidden input, Enter to skip): ')
        if entered:
            candidate = {**data, **updates, key: entered}
            problem = validate(key, entered, candidate)
            if problem:
                print(f'{key}: {problem}; value not saved')
            else:
                updates[key] = entered
    if updates or 'MIGRATION_DATABASE_URL' in data:
        save(lines, updates)
    return report(values(read_lines()))


if __name__ == '__main__':
    sys.exit(main())
