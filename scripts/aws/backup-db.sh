#!/usr/bin/env bash
# Nightly PostgreSQL/PostGIS logical backup, uploaded to the private S3 bucket
# (AWS Starter Kit: Object Storage). Run from the repository root.
#
#   bash scripts/aws/backup-db.sh
#
# Schedule it with cron (server time is UTC):
#   15 19 * * * cd /opt/gozipp && bash scripts/aws/backup-db.sh >> /var/log/gozipp-backup.log 2>&1
#
# Retention: add an S3 lifecycle rule on prefix backups/db/ (e.g. expire after
# 30 days) instead of deleting objects here - AWS keeps it reliable and free.
set -euo pipefail
cd "$(dirname "$0")/../.."

[ -f .env ] || { echo "Missing .env" >&2; exit 1; }

# Read single keys without sourcing the whole file (values may contain spaces).
get_env() { grep -E "^$1=" .env | tail -1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//'; }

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

COMPOSE="docker compose -f docker-compose.aws.yml"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
KEY="backups/db/${DB_NAME}-${STAMP}.sql.gz"
TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT

echo "==> Dumping ${DB_NAME} as ${DB_USER}"
$COMPOSE exec -T gozipp-db \
  pg_dump -U "$DB_USER" -d "$DB_NAME" --no-owner --clean --if-exists | gzip -9 > "$TMP"

SIZE=$(wc -c < "$TMP" | tr -d ' ')
if [ "$SIZE" -lt 1024 ]; then
  echo "Backup is suspiciously small (${SIZE} bytes); aborting upload" >&2
  exit 1
fi

echo "==> Uploading s3://${BUCKET}/${KEY} (${SIZE} bytes)"
if [ "$USE_ROLE" = "true" ] && command -v aws >/dev/null 2>&1; then
  aws s3 cp "$TMP" "s3://${BUCKET}/${KEY}" --region "$REGION"
  echo "==> Verifying object size"
  aws s3 ls "s3://${BUCKET}/${KEY}" --region "$REGION" | awk '{print "remote size:", $3}'
else
  docker run --rm -i \
    -e AWS_ACCESS_KEY_ID="$(get_env AWS_ACCESS_KEY_ID)" \
    -e AWS_SECRET_ACCESS_KEY="$(get_env AWS_SECRET_ACCESS_KEY)" \
    -e AWS_DEFAULT_REGION="$REGION" \
    amazon/aws-cli s3 cp - "s3://${BUCKET}/${KEY}" < "$TMP"
  echo "==> Verifying object size"
  docker run --rm \
    -e AWS_ACCESS_KEY_ID="$(get_env AWS_ACCESS_KEY_ID)" \
    -e AWS_SECRET_ACCESS_KEY="$(get_env AWS_SECRET_ACCESS_KEY)" \
    -e AWS_DEFAULT_REGION="$REGION" \
    amazon/aws-cli s3 ls "s3://${BUCKET}/${KEY}" | awk '{print "remote size:", $3}'
fi

echo "Backup complete: s3://${BUCKET}/${KEY}"
