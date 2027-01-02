#!/usr/bin/env bash
# Restore a dump produced by scripts/aws/backup-db.sh.
# The dump is taken with --clean --if-exists, so it replaces existing objects.
#
#   bash scripts/aws/restore-db.sh s3://gozipp-docs-private/backups/db/gozipp_db-20260101T031500Z.sql.gz
#   bash scripts/aws/restore-db.sh /path/to/local-dump.sql.gz
#
# Encrypted backups (.cms) are opened on the computer that holds the private key, never here:
#   bash scripts/aws/open-backup.sh <file.sql.gz.cms>     then copy the .sql.gz to the server and give its path
set -euo pipefail
cd "$(dirname "$0")/../.."

SOURCE="${1:-}"
[ -n "$SOURCE" ] || { echo "Usage: $0 <s3://bucket/key | local-file.sql.gz>" >&2; exit 1; }
case "$SOURCE" in *.cms)
  echo "This backup is encrypted. Open it with scripts/aws/open-backup.sh where the private key is, then restore the .sql.gz file." >&2
  exit 1;;
esac
[ -f .env ] || { echo "Missing .env" >&2; exit 1; }

get_env() { grep -E "^$1=" .env | tail -1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' || true; }
DB_USER="$(get_env DB_USER)"; DB_USER="${DB_USER:-gozipp_user}"
DB_NAME="$(get_env DB_NAME)"; DB_NAME="${DB_NAME:-gozipp_db}"
REGION="$(get_env AWS_REGION)"; REGION="${REGION:-ap-southeast-1}"
USE_ROLE="$(get_env AWS_USE_INSTANCE_ROLE | tr '[:upper:]' '[:lower:]')"

COMPOSE="docker compose -f docker-compose.aws.yml"

echo "About to restore into database '${DB_NAME}' on this host."
echo "Every existing table will be dropped and replaced."
read -r -p "Type the database name to continue: " CONFIRM
[ "$CONFIRM" = "$DB_NAME" ] || { echo "Aborted"; exit 1; }

TMP="$(mktemp)"; trap 'rm -f "$TMP"' EXIT

case "$SOURCE" in
  s3://*)
    echo "==> Downloading $SOURCE"
    if [ "$USE_ROLE" = "true" ] && command -v aws >/dev/null 2>&1; then
      aws s3 cp "$SOURCE" "$TMP" --region "$REGION"
    else
      docker run --rm -i \
        -e AWS_ACCESS_KEY_ID="$(get_env AWS_ACCESS_KEY_ID)" \
        -e AWS_SECRET_ACCESS_KEY="$(get_env AWS_SECRET_ACCESS_KEY)" \
        -e AWS_DEFAULT_REGION="$REGION" \
        amazon/aws-cli s3 cp "$SOURCE" - > "$TMP"
    fi
    ;;
  *)
    cp "$SOURCE" "$TMP"
    ;;
esac

echo "==> Restoring"
gunzip -c "$TMP" | $COMPOSE exec -T gozipp-db \
  psql -v ON_ERROR_STOP=1 -U "$DB_USER" -d "$DB_NAME" >/dev/null

echo "==> Verifying"
$COMPOSE exec -T gozipp-db \
  psql -U "$DB_USER" -d "$DB_NAME" -c "select count(*) as tables from information_schema.tables where table_schema='public';"

echo "Restore complete. Restart the API so caches and pools reconnect:"
echo "  docker compose -f docker-compose.aws.yml restart gozipp-api"
