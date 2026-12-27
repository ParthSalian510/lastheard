#!/bin/bash
# The real test: Fluent Bit and Lastheard in Docker. One source stops, then Fluent Bit restarts.
# Exactly one alert may arrive, and it must be about the source that stopped.
set -euo pipefail
cd "$(dirname "$0")/.."
export QUIET_AFTER=25
dc="docker compose -f compose.yaml -f example/compose.test.yaml"
alerts() { $dc logs --no-log-prefix receiver | grep '^ALERT' || true; }
stop() { code=$?; [ $code = 0 ] || { alerts; $dc logs --tail 40 lastheard fluent-bit mail; }; $dc down -v --timeout 2 >/dev/null 2>&1; exit $code; }
trap stop EXIT
fail() { echo "FAIL: $1"; exit 1; }
wait_for() { for _ in $(seq "$2"); do if eval "$3"; then echo "ok: $1"; return; fi; sleep 1; done; fail "$1"; }

mkdir -p example/certs
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=mail -addext subjectAltName=DNS:mail -keyout example/certs/mail.key -out example/certs/mail.crt 2>/dev/null
chmod 644 example/certs/mail.key
$dc up -d --build --quiet-pull 2>&1 | tail -3

wait_for "the page shows all six sources" 40 'curl -fs localhost:4680 | grep -q "All 6 sources are as usual"'
wait_for "one alert arrives" 70 '[ "$(alerts | wc -l)" = 1 ]'
alerts | grep -q "^ALERT fw-branch-2 has gone quiet" || fail "the alert is about fw-branch-2"
wait_for "the same alert arrives by email, over TLS" 15 'curl -fs localhost:8025/api/v1/messages | grep -q "fw-branch-2 has gone quiet"'

$dc restart --timeout 2 fluent-bit >/dev/null 2>&1
sleep 8
[ "$(curl -fs localhost:4680 | grep -c "1 of 6 sources is quiet")" = 1 ] || fail "after Fluent Bit restarts, the quiet source is still known"
$dc restart --timeout 5 lastheard >/dev/null 2>&1
sleep 25
curl -fs localhost:4680 | grep -q "1 of 6 sources is quiet" || fail "after Lastheard restarts, the quiet source is still known"
[ "$(alerts | wc -l)" = 1 ] || fail "restarts raise no more alerts"
[ "$(curl -fs localhost:8025/api/v1/messages | grep -o '"messages_count":[0-9]*')" = '"messages_count":1' ] || fail "one email only"
echo "ok: both restarts, and still exactly one alert"
$dc exec -T lastheard wget -qO- http://127.0.0.1:4680/healthz
[ "$($dc exec -T lastheard id -u)" != 0 ] || fail "not running as root"
echo "PASS"
