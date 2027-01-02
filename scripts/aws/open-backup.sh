#!/usr/bin/env bash
# Opens an encrypted backup on the computer that holds the private key. Asks for the passphrase.
#   bash scripts/aws/open-backup.sh gozipp_db-20270102T191500Z.sql.gz.cms
set -euo pipefail
IN="${1:-}"; [ -f "$IN" ] && [ "${IN%.cms}" != "$IN" ] || { echo "Usage: $0 <file.sql.gz.cms>" >&2; exit 1; }
KEY="${BACKUP_KEY_DIR:-$HOME/GOZIPP-backup-key}/gozipp-backup-private.pem"
OUT="${IN%.cms}"
[ ! -e "$OUT" ] || { echo "$OUT มีอยู่แล้ว" >&2; exit 1; }
read -rsp "รหัสผ่านกุญแจ: " PASS; echo; export PASS
umask 077
openssl cms -decrypt -binary -inform DER -in "$IN" -inkey "$KEY" -passin env:PASS -out "$OUT.part" \
  && gzip -t < "$OUT.part" || { rm -f "$OUT.part"; echo "เปิดไม่ได้: รหัสผ่านผิด หรือไฟล์เสียหาย" >&2; exit 1; }
mv "$OUT.part" "$OUT"
echo "เปิดแล้ว: $OUT (มีข้อมูลลูกค้า ลบทิ้งเมื่อใช้เสร็จ)"
