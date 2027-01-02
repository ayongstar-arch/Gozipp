#!/usr/bin/env bash
# Connects the staff Telegram group to the alerts. Run it on the server, in a terminal:
#   ssh -t gozipp-prod "bash /opt/gozipp/scripts/aws/setup-alerts.sh"
# First create the bot with @BotFather, add it to the group and send /start in the group.
# The token is typed hidden, kept only in .env (mode 600), and never printed.
set -euo pipefail
cd "$(dirname "$0")/../.."
[ -f .env ] || { echo "Missing .env" >&2; exit 1; }

read -rsp "วาง token จาก BotFather แล้วกด Enter (จะไม่แสดงบนจอ): " TOKEN; echo
export TOKEN
python3 - <<'PY'
import json, os, re, sys, tempfile, urllib.request
token = os.environ['TOKEN'].strip()
if not re.fullmatch(r'\d{6,}:[A-Za-z0-9_-]{30,}', token):
    sys.exit('รูปแบบ token ไม่ถูกต้อง คัดลอกจาก BotFather มาใหม่ทั้งบรรทัด')
base = os.environ.get('TELEGRAM_API', 'https://api.telegram.org') + '/bot' + token
try:
    updates = json.load(urllib.request.urlopen(base + '/getUpdates', timeout=15))['result']
except Exception as e:
    sys.exit('Telegram ไม่รับ token นี้ (%s)' % getattr(e, 'code', type(e).__name__))
groups = {}
for u in updates:
    chat = (u.get('message') or u.get('my_chat_member') or {}).get('chat') or {}
    if chat.get('type') in ('group', 'supergroup'):
        groups[chat['id']] = chat.get('title', '')
    new = (u.get('message') or {}).get('migrate_to_chat_id')
    if new:
        groups.pop(chat.get('id'), None)
        groups[new] = chat.get('title', '')
if not groups:
    sys.exit('ยังไม่พบกลุ่ม: เพิ่มบอตเข้ากลุ่ม พิมพ์ /start ในกลุ่ม แล้วรันคำสั่งนี้ใหม่')
if len(groups) > 1:
    sys.exit('บอตอยู่หลายกลุ่ม (%s) ให้เหลือเฉพาะกลุ่มทีมงาน แล้วรันใหม่' % ', '.join(groups.values()))
(chat_id, title), = groups.items()
line = 'ALERT_WEBHOOK_URL=https://api.telegram.org/bot%s/sendMessage?chat_id=%s\n' % (token, chat_id)
lines = [l for l in open('.env', encoding='utf-8').read().splitlines(True) if not l.startswith('ALERT_WEBHOOK_URL=')]
if lines and not lines[-1].endswith('\n'):
    lines[-1] += '\n'
fd, tmp = tempfile.mkstemp(dir='.', prefix='.env.new.')  # created with mode 600
with os.fdopen(fd, 'w', encoding='utf-8') as f:
    f.writelines(lines + [line])
os.replace(tmp, '.env')
print('พบกลุ่ม "%s" และบันทึกแล้ว' % title)
PY
unset TOKEN

bash scripts/aws/verify-deploy.sh --test-alert

# The API reads .env when its container is created; keep the version that is running now.
image=$(docker inspect gozipp-api --format '{{.Config.Image}}')
echo "กำลังเปิด API ใหม่เพื่อใช้ค่านี้ (ประมาณ 30 วินาที)"
GOZIPP_IMAGE_TAG="${image##*:}" docker compose -f docker-compose.aws.yml up -d --no-deps --no-build gozipp-api >/dev/null 2>&1
for _ in $(seq 1 30); do
  [ "$(docker inspect gozipp-api --format '{{.State.Health.Status}}' 2>/dev/null)" = "healthy" ] && { echo "เสร็จแล้ว API ทำงานปกติ"; exit 0; }
  sleep 3
done
echo "API ยังไม่พร้อม ให้แจ้งผู้ดูแล" >&2
exit 1
