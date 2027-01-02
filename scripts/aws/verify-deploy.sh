#!/usr/bin/env bash
# Post-deploy smoke test for the AWS Starter Kit installation.
# Also usable as a 5-minute uptime monitor from cron.
#
#   bash scripts/aws/verify-deploy.sh            # full report, exit 1 on failure
#   bash scripts/aws/verify-deploy.sh --alert    # quiet; tells the chat when it breaks (two runs in a row),
#                                                # every hour while broken, and when it is back
#   bash scripts/aws/verify-deploy.sh --test-alert   # sends one test message
#
# Optional in .env: ALERT_WEBHOOK_URL, for one of
#   Telegram     https://api.telegram.org/bot<TOKEN>/sendMessage?chat_id=<ID>
#   Discord, Slack or Google Chat: the incoming webhook address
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

notify() { # text
  [ -n "$WEBHOOK" ] || { echo "ALERT_WEBHOOK_URL is not set"; return 1; }
  # The address holds a secret: it goes through the environment, never the process list or the log.
  WEBHOOK="$WEBHOOK" TEXT="GOZIPP: $1" python3 - <<'PY'
import json, os, sys, urllib.parse, urllib.request
url, text = os.environ['WEBHOOK'], os.environ['TEXT']
body = {'text': text}
try:
    u = urllib.parse.urlsplit(url)
    host = u.hostname or ''
    if host == 'api.telegram.org':
        body['chat_id'] = urllib.parse.parse_qs(u.query).get('chat_id', [''])[0]
        url = urllib.parse.urlunsplit(u._replace(query=''))
    elif host in ('discord.com', 'discordapp.com') or host.endswith(('.discord.com', '.discordapp.com')):
        body = {'content': text}
    req = urllib.request.Request(url, json.dumps(body).encode(), {'Content-Type': 'application/json', 'User-Agent': 'gozipp-monitor'})
    urllib.request.urlopen(req, timeout=10).read()
except Exception as e:
    print('alert could not be sent:', type(e).__name__, getattr(e, 'code', ''))
    sys.exit(1)
PY
}

if [ "$MODE" = "--test-alert" ]; then
  notify "ทดสอบการแจ้งเตือน ถ้าเห็นข้อความนี้แปลว่าใช้งานได้แล้ว" && echo "Test message sent"
  exit
fi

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

# 7. Disk space and last night's backup
used=$(df --output=pcent / 2>/dev/null | tail -1 | tr -dc '0-9')
if [ "${used:-0}" -lt 85 ]; then ok "disk ${used}% used"; else fail "disk ${used}% used"; fi
BACKUP_LOG=logs/gozipp-backup.log
if [ -n "$(find "$BACKUP_LOG" -mmin -1560 2>/dev/null)" ] && tail -3 "$BACKUP_LOG" | grep -q "Backup complete"; then
  ok "nightly backup finished"
else
  fail "no finished nightly backup in the last 26 hours"
fi

echo
if [ "${#failures[@]}" -gt 0 ]; then
  echo "${#failures[@]} check(s) failed:"
  printf ' - %s\n' "${failures[@]}"
else
  echo "All checks passed."
fi

# Only the scheduled run talks to the chat. STATE holds "<failed runs in a row> <time of the last message>".
if [ "$MODE" = "--alert" ]; then
  STATE=logs/health-alert.state
  mkdir -p logs
  runs=0; sent=0
  [ -f "$STATE" ] && read -r runs sent < "$STATE"
  now=$(date +%s)
  if [ "${#failures[@]}" -gt 0 ]; then
    runs=$((runs + 1))
    if [ "$runs" -ge 2 ] && [ $((now - sent)) -ge 3600 ]; then
      notify "ระบบมีปัญหา
$(printf -- '- %s\n' "${failures[@]}")" && sent=$now
    fi
    echo "$runs $sent" > "$STATE"
  else
    [ "$sent" -gt 0 ] && notify "ระบบกลับมาปกติแล้ว"
    rm -f "$STATE"
  fi
fi
[ "${#failures[@]}" -eq 0 ]
