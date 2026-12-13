#!/usr/bin/env bash
# Post-deploy smoke test for the AWS Starter Kit installation.
# Also usable as a 5-minute uptime monitor from cron.
#
#   bash scripts/aws/verify-deploy.sh            # full report, exit 1 on failure
#   bash scripts/aws/verify-deploy.sh --alert    # quiet; reports only failures
#
# Optional in .env: ALERT_WEBHOOK_URL (Slack/LINE/Google Chat style JSON POST)
#
# Cron (every 5 minutes):
#   */5 * * * * cd /opt/gozipp && bash scripts/aws/verify-deploy.sh --alert >> /var/log/gozipp-health.log 2>&1
set -uo pipefail
cd "$(dirname "$0")/../.."

MODE="${1:-}"
[ -f .env ] || { echo "Missing .env" >&2; exit 1; }
get_env() { grep -E "^$1=" .env | tail -1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' -e 's/[[:space:]]*#.*//'; }

TLS_DOMAINS="$(get_env TLS_DOMAINS)"
TLS_DOMAINS="${TLS_DOMAINS:-gozipp.app,www.gozipp.app,api.gozipp.app,admin.gozipp.app,driver.gozipp.app}"
PRIMARY="${TLS_DOMAINS%%,*}"
API="api.${PRIMARY}"
ADMIN="admin.${PRIMARY}"
DRIVER="driver.${PRIMARY}"
WEBHOOK="$(get_env ALERT_WEBHOOK_URL)"

failures=()
ok()   { [ "$MODE" = "--alert" ] || echo "  PASS  $1"; }
fail() { echo "  FAIL  $1"; failures+=("$1"); }

status() { # url [insecure]
  curl -s -o /dev/null -m 10 -w '%{http_code}' "$@" 2>/dev/null || true
}

echo "Checking ${PRIMARY} deployment"

# 1. Containers
running=$(docker compose -f docker-compose.aws.yml ps --status running --format '{{.Name}}' 2>/dev/null | wc -l | tr -d ' ')
if [ "${running:-0}" -ge 6 ]; then ok "containers running (${running})"; else fail "only ${running} containers running"; fi

# 2. HTTP -> HTTPS redirect
code=$(curl -s -o /dev/null -m 10 -w '%{http_code}' "http://${PRIMARY}/" 2>/dev/null || true)
case "$code" in 301|302|308) ok "http redirect (${code})";; *) fail "http://${PRIMARY} returned ${code} (expected 301/308)";; esac

# 3. Public pages over HTTPS
for host in "$PRIMARY" "$ADMIN" "$DRIVER"; do
  code=$(status "https://${host}/")
  case "$code" in 200|307|308) ok "https://${host} (${code})";; *) fail "https://${host} returned ${code}";; esac
done

# 4. API health (backend + database + Redis adapter boot)
body=$(curl -s -m 10 "https://${API}/api/v1/health" 2>/dev/null || true)
if printf '%s' "$body" | grep -q '"ok":true'; then ok "api health"; else fail "api health: ${body:-no response}"; fi

# 5. Socket.IO handshake (proves WebSocket transport and Redis adapter are up)
code=$(status "https://${API}/socket.io/?EIO=4&transport=polling")
if [ "$code" = "200" ]; then ok "socket.io handshake"; else fail "socket.io handshake returned ${code}"; fi

# 6. TLS certificate expiry
if command -v openssl >/dev/null 2>&1; then
  end=$(echo | openssl s_client -servername "$PRIMARY" -connect "${PRIMARY}:443" 2>/dev/null \
        | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)
  if [ -n "$end" ]; then
    days=$(( ( $(date -d "$end" +%s) - $(date +%s) ) / 86400 ))
    if [ "$days" -ge 14 ]; then ok "certificate valid for ${days} days"; else fail "certificate expires in ${days} days"; fi
  else
    fail "could not read the TLS certificate"
  fi
else
  ok "openssl not installed; skipping certificate check"
fi

echo
if [ "${#failures[@]}" -eq 0 ]; then
  echo "All checks passed."
  exit 0
fi

echo "${#failures[@]} check(s) failed:"
printf ' - %s\n' "${failures[@]}"

if [ -n "$WEBHOOK" ]; then
  text="GOZIPP health check failed on $(hostname): $(printf '%s; ' "${failures[@]}")"
  curl -s -m 10 -X POST -H 'Content-Type: application/json' \
    -d "{\"text\":\"${text}\"}" "$WEBHOOK" >/dev/null || true
fi
exit 1
