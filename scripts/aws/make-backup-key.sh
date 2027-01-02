#!/usr/bin/env bash
# Makes the key pair for the database backups. Run it on the owner's computer, not on the server:
#   bash scripts/aws/make-backup-key.sh [ssh-host]     (default host: gozipp-prod)
# The private key stays in <home>/GOZIPP-backup-key, locked with a passphrase typed here. Only the certificate,
# which can lock but not open, goes to the server. Lose the key or the passphrase and the backups are gone.
set -euo pipefail
export MSYS2_ARG_CONV_EXCL='/CN'
HOST="${1:-gozipp-prod}"
DIR="${BACKUP_KEY_DIR:-$HOME/GOZIPP-backup-key}"
KEY="$DIR/gozipp-backup-private.pem"; CERT="$DIR/gozipp-backup-cert.pem"
[ ! -e "$KEY" ] || { echo "มีกุญแจอยู่แล้วที่ $DIR จึงไม่สร้างทับ" >&2; exit 1; }

read -rsp "ตั้งรหัสผ่านกุญแจ อย่างน้อย 12 ตัวอักษร (จะไม่แสดงบนจอ): " PASS; echo
[ "${#PASS}" -ge 12 ] || { echo "รหัสสั้นเกินไป" >&2; exit 1; }
read -rsp "พิมพ์รหัสผ่านเดิมอีกครั้ง: " AGAIN; echo
[ "$PASS" = "$AGAIN" ] || { echo "รหัสไม่ตรงกัน" >&2; exit 1; }
export PASS

umask 077; mkdir -p "$DIR"
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:4096 -aes-256-cbc -pass env:PASS -out "$KEY" 2>/dev/null
openssl req -x509 -new -key "$KEY" -passin env:PASS -subj "/CN=GOZIPP database backup" -days 3650 -out "$CERT"

# Prove the pair works before anything depends on it.
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
echo "gozipp $(date)" > "$T/a"
openssl cms -encrypt -binary -aes-256-gcm -outform DER -in "$T/a" -out "$T/b" -recip "$CERT" -keyopt rsa_padding_mode:oaep
openssl cms -decrypt -binary -inform DER -in "$T/b" -inkey "$KEY" -passin env:PASS -out "$T/c"
cmp "$T/a" "$T/c" || { echo "กุญแจใช้งานไม่ได้" >&2; exit 1; }
unset PASS AGAIN
echo "สร้างกุญแจแล้วที่ $DIR"

ssh "$HOST" 'set -e; cd /opt/gozipp; mkdir -p data; cat > data/backup-cert.pem; openssl x509 -in data/backup-cert.pem -noout
  grep -q "^BACKUP_CERT_FILE=" .env || { [ -z "$(tail -c1 .env)" ] || echo >> .env; echo "BACKUP_CERT_FILE=data/backup-cert.pem" >> .env; }' < "$CERT"
echo "ส่งใบรับรองไปเซิร์ฟเวอร์แล้ว ไฟล์สำรองครั้งต่อไปจะถูกเข้ารหัส"
echo "สำคัญ: คัดลอกโฟลเดอร์นี้เก็บอีกที่ (เช่น USB) และจดรหัสผ่านแยกไว้ ถ้าหายจะเปิดไฟล์สำรองไม่ได้อีก"
