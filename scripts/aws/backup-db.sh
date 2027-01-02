#!/usr/bin/env bash
# Nightly PostgreSQL/PostGIS logical backup: dump, prove that it restores, encrypt, upload.
#
# Encryption: with BACKUP_CERT_FILE set in .env the dump is encrypted for that certificate. The private key
# is never on this server (scripts/aws/make-backup-key.sh), so neither a break-in here nor a leaked bucket
# opens old backups. Without the setting the dump is uploaded as it is, with a warning.
# Place: .env.backup (scripts/aws/setup-backup-bucket.sh) names a bucket of its own. That file is not given to
# any container, so the app cannot reach the backups. Without it they go to the app's private bucket.
#
#   bash scripts/aws/backup-db.sh
#
# Schedule it with cron (server time is UTC):
#   15 19 * * * cd /opt/gozipp && bash scripts/aws/backup-db.sh >> /var/log/gozipp-backup.log 2>&1
#
# Nothing is deleted here: on S3 use a lifecycle rule; Lightsail buckets have none, so clear them by hand.
set -euo pipefail
cd "$(dirname "$0")/../.."

[ -f .env ] || { echo "Missing .env" >&2; exit 1; }

# Read single keys without sourcing the whole file (values may contain spaces).
get_env() { grep -E "^$1=" .env | tail -1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' || true; }

DB_USER="$(get_env DB_USER)"; DB_USER="${DB_USER:-gozipp_user}"
DB_NAME="$(get_env DB_NAME)"; DB_NAME="${DB_NAME:-gozipp_db}"
BUCKET="$(get_env AWS_S3_PRIVATE_BUCKET)"; BUCKET="${BUCKET:-$(get_env AWS_S3_BUCKET)}"
REGION="$(get_env AWS_REGION)"; REGION="${REGION:-ap-southeast-1}"

USE_ROLE="$(get_env AWS_USE_INSTANCE_ROLE | tr '[:upper:]' '[:lower:]')"
[ -n "$BUCKET" ] || { echo "Set AWS_S3_PRIVATE_BUCKET in .env" >&2; exit 1; }
if [ "$USE_ROLE" != "true" ]; then
  for key in AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY; do
    [ -n "$(get_env "$key")" ] || { echo "Missing $key in .env (or set AWS_USE_INSTANCE_ROLE=true)" >&2; exit 1; }
  done
fi

CERT="$(get_env BACKUP_CERT_FILE)"
if [ -n "$CERT" ]; then
  openssl x509 -in "$CERT" -noout 2>/dev/null || { echo "BACKUP_CERT_FILE is set but ${CERT} is not a certificate" >&2; exit 1; }
fi
if [ -f .env.backup ]; then
  get_backup() { grep -E "^$1=" .env.backup | tail -1 | cut -d= -f2- || true; }
  BUCKET="$(get_backup BACKUP_BUCKET)"; REGION="$(get_backup BACKUP_REGION)"
  AWS_ACCESS_KEY_ID="$(get_backup BACKUP_ACCESS_KEY_ID)"; AWS_SECRET_ACCESS_KEY="$(get_backup BACKUP_SECRET_ACCESS_KEY)"
  [ -n "$BUCKET" ] && [ -n "$REGION" ] && [ -n "$AWS_ACCESS_KEY_ID" ] && [ -n "$AWS_SECRET_ACCESS_KEY" ] \
    || { echo ".env.backup is incomplete; run scripts/aws/setup-backup-bucket.sh" >&2; exit 1; }
elif [ "$USE_ROLE" != "true" ]; then
  AWS_ACCESS_KEY_ID="$(get_env AWS_ACCESS_KEY_ID)"; AWS_SECRET_ACCESS_KEY="$(get_env AWS_SECRET_ACCESS_KEY)"
fi
# Keys go through the environment, never the command line. With an instance role there are none to pass.
[ -z "${AWS_ACCESS_KEY_ID:-}" ] || export AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY
export AWS_DEFAULT_REGION="$REGION"
aws_cli() {
  if command -v aws >/dev/null 2>&1; then aws "$@"
  else docker run --rm -i -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY -e AWS_DEFAULT_REGION amazon/aws-cli "$@"; fi
}

COMPOSE="docker compose -f docker-compose.aws.yml"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
KEY="backups/db/${DB_NAME}-${STAMP}.sql.gz"
TMP="$(mktemp)"
CHECK_DB=gozipp_restore_check
CHECKING=0
psql_db() { $COMPOSE exec -T gozipp-db psql -v ON_ERROR_STOP=1 -qAt -U "$DB_USER" "$@"; }
cleanup() {
  rm -f "$TMP" "$TMP.cms"
  [ "$CHECKING" = 0 ] || psql_db -d "$DB_NAME" -c "DROP DATABASE IF EXISTS ${CHECK_DB}" </dev/null >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "==> Dumping ${DB_NAME} as ${DB_USER}"
$COMPOSE exec -T gozipp-db \
  pg_dump -U "$DB_USER" -d "$DB_NAME" --no-owner --clean --if-exists | gzip -9 > "$TMP"

SIZE=$(wc -c < "$TMP" | tr -d ' ')
if [ "$SIZE" -lt 1024 ]; then
  echo "Backup is suspiciously small (${SIZE} bytes); aborting upload" >&2
  exit 1
fi

# A backup nobody has restored is a guess: load it into a throwaway database and compare. Skipped once it is large.
if [ "$SIZE" -lt 52428800 ]; then
  echo "==> Test restore into ${CHECK_DB}"
  COUNT="SELECT (SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE')
    || ' tables, ' || (SELECT count(*) FROM passengers) || ' passengers, ' || (SELECT count(*) FROM drivers) || ' drivers'"
  CHECKING=1
  psql_db -d "$DB_NAME" -c "DROP DATABASE IF EXISTS ${CHECK_DB}" </dev/null 2>/dev/null
  psql_db -d "$DB_NAME" -c "CREATE DATABASE ${CHECK_DB} TEMPLATE template0" </dev/null
  gunzip -c "$TMP" | psql_db -d "$CHECK_DB" >/dev/null 2>&1 || { echo "The dump does not restore; nothing was uploaded" >&2; exit 1; }
  live="$(psql_db -d "$DB_NAME" -c "$COUNT" </dev/null)"
  copy="$(psql_db -d "$CHECK_DB" -c "$COUNT" </dev/null)"
  echo "live: ${live} | restored: ${copy}"
  # People may sign up while this runs, so only the table count has to be equal.
  [ -n "$copy" ] && [ "${live%% *}" = "${copy%% *}" ] || { echo "The restored copy differs; nothing was uploaded" >&2; exit 1; }
fi

FILE="$TMP"
if [ -n "$CERT" ]; then
  echo "==> Encrypting"
  openssl cms -encrypt -binary -aes-256-gcm -outform DER -in "$TMP" -out "$TMP.cms" \
    -recip "$CERT" -keyopt rsa_padding_mode:oaep
  FILE="$TMP.cms"; KEY="${KEY}.cms"
else
  echo "WARNING: BACKUP_CERT_FILE is not set; this backup is NOT encrypted"
fi
SIZE=$(wc -c < "$FILE" | tr -d ' ')

echo "==> Uploading s3://${BUCKET}/${KEY} (${SIZE} bytes)"
aws_cli s3 cp - "s3://${BUCKET}/${KEY}" --only-show-errors < "$FILE"
REMOTE="$(aws_cli s3 ls "s3://${BUCKET}/${KEY}" </dev/null | awk '{print $3}')"
echo "remote size: ${REMOTE}"
[ "$REMOTE" = "$SIZE" ] || { echo "The uploaded file is not complete" >&2; exit 1; }

echo "Backup complete: s3://${BUCKET}/${KEY}"
