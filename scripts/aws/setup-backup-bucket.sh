#!/usr/bin/env bash
# Sends the backups to a bucket of their own. Run it on the server, in a terminal:
#   ssh -t gozipp-prod "bash /opt/gozipp/scripts/aws/setup-backup-bucket.sh"
# First, in the Lightsail console: create a bucket (all objects private, versioning on) and an access key for it.
# Do not attach the bucket to the instance: the app would then reach it too.
set -euo pipefail
cd "$(dirname "$0")/../.."
MAIN="$(grep -E '^(AWS_S3_BUCKET|AWS_S3_PRIVATE_BUCKET)=' .env | cut -d= -f2- | tr -d '"')"
read -rp "ชื่อถังสำหรับไฟล์สำรอง: " BUCKET
[[ "$BUCKET" =~ ^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$ ]] || { echo "ชื่อถังไม่ถูกต้อง" >&2; exit 1; }
! grep -qxF "$BUCKET" <<< "$MAIN" || { echo "นี่คือถังของแอป ต้องเป็นถังใหม่" >&2; exit 1; }
read -rp "Region [ap-southeast-1]: " REGION; REGION="${REGION:-ap-southeast-1}"
read -rsp "Access key ID (ไม่แสดงบนจอ): " AWS_ACCESS_KEY_ID; echo
read -rsp "Secret access key (ไม่แสดงบนจอ): " AWS_SECRET_ACCESS_KEY; echo
export AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_DEFAULT_REGION="$REGION"
echo ok | aws s3 cp - "s3://$BUCKET/setup-check.txt" --only-show-errors && [ "$(aws s3 cp "s3://$BUCKET/setup-check.txt" -)" = ok ] \
  || { echo "เขียนลงถังนี้ไม่ได้ ตรวจชื่อถัง region และ key" >&2; exit 1; }
CODE="$(curl -s -o /dev/null -m 10 -w '%{http_code}' "https://$BUCKET.s3.$REGION.amazonaws.com/setup-check.txt")"
aws s3 rm "s3://$BUCKET/setup-check.txt" --only-show-errors
[ "$CODE" = 403 ] || { echo "หยุด: ถังนี้อาจเปิดให้คนภายนอกอ่านได้ (ได้รหัส $CODE) ตั้งเป็น All objects are private ก่อน" >&2; exit 1; }
umask 077
printf 'BACKUP_BUCKET=%s\nBACKUP_REGION=%s\nBACKUP_ACCESS_KEY_ID=%s\nBACKUP_SECRET_ACCESS_KEY=%s\n' \
  "$BUCKET" "$REGION" "$AWS_ACCESS_KEY_ID" "$AWS_SECRET_ACCESS_KEY" > .env.backup.new
mv .env.backup.new .env.backup
echo "บันทึกแล้ว กำลังสำรองข้อมูลครั้งแรก"
bash scripts/aws/backup-db.sh
