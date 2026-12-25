#!/usr/bin/env bash
# Deploy GOZIPP on the 2 GB AWS Web Hosting (M-Growth) server using images built in CI.
# Usage: scripts/aws/deploy.sh [image-tag]   (default: latest; use a git SHA to pin or roll back)
# One-time: docker login ghcr.io -u <github-user>   (token with read:packages)
set -euo pipefail
cd "$(dirname "$0")/../.."

COMPOSE="docker compose -f docker-compose.aws.yml"
export GOZIPP_IMAGE_TAG="${1:-latest}"

[ -f .env ] || { echo "Missing .env"; exit 1; }
get_env_val() {
  grep -E "^$1=" .env | tail -1 | cut -d= -f2- | sed -e 's/[[:space:]]*#.*//' -e 's/^"//' -e 's/"$//'
}
use_role=$(printf '%s' "$(get_env_val AWS_USE_INSTANCE_ROLE)" | tr '[:upper:]' '[:lower:]')
for v in DB_PASSWORD REDIS_PASSWORD JWT_SECRET PIN_PEPPER WALLET_SECRET \
         AWS_REGION AWS_S3_BUCKET AWS_S3_PRIVATE_BUCKET; do
  grep -qE "^${v}=.+" .env || { echo "Missing ${v} in .env"; exit 1; }
done
if [ "$use_role" != "true" ]; then
  for v in AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY; do
    grep -qE "^${v}=.+" .env || { echo "Missing ${v} in .env (or set AWS_USE_INSTANCE_ROLE=true)"; exit 1; }
  done
fi
jwt_len=$(printf '%s' "$(get_env_val JWT_SECRET)" | wc -c | tr -d ' ')
pin_len=$(printf '%s' "$(get_env_val PIN_PEPPER)" | wc -c | tr -d ' ')
[ "${jwt_len:-0}" -ge 64 ] || { echo "Refusing to deploy: JWT_SECRET must be >= 64 chars (got ${jwt_len})"; exit 1; }
[ "${pin_len:-0}" -ge 32 ] || { echo "Refusing to deploy: PIN_PEPPER must be >= 32 chars (got ${pin_len})"; exit 1; }
net_pub=$(printf '%s' "$(get_env_val NETWORK_PUBLIC_ENABLED)" | tr '[:upper:]' '[:lower:]')
if [ "$net_pub" = "true" ]; then
  hp_len=$(printf '%s' "$(get_env_val HOSPITAL_PII_KEY)" | wc -c | tr -d ' ')
  [ "${hp_len:-0}" -ge 32 ] || { echo "Refusing to deploy: HOSPITAL_PII_KEY must be >= 32 chars when NETWORK_PUBLIC_ENABLED=true (got ${hp_len})"; exit 1; }
fi

# Guard against deploying a development .env or OTP/captcha bypasses to production.
if grep -qE '^NODE_ENV=development' .env; then
  echo "Refusing to deploy: .env still has NODE_ENV=development"
  exit 1
fi
for flag in ALLOW_TEST_OTP ALLOW_REGISTRATION_WITHOUT_OTP MOCK_SMS SEED_DEMO_DATA; do
  value=$(grep -E "^${flag}=" .env | tail -1 | cut -d= -f2- \
    | sed -e 's/[[:space:]]*#.*//' -e 's/["[:space:]]//g' \
    | tr '[:upper:]' '[:lower:]')
  if [ "$value" = "true" ]; then
    echo "Refusing to deploy: ${flag}=true is for local development only"
    exit 1
  fi
done
swapon --show | grep -q . || echo "WARNING: no swap active; run setup-vps.sh first (2 GB swap recommended)"

# TLS state lives on the host and is bind-mounted into the gateway container.
mkdir -p data/letsencrypt data/certbot-webroot data/nginx-tls

$COMPOSE pull gozipp-api gozipp-passenger gozipp-admin gozipp-driver
$COMPOSE up -d --no-build --remove-orphans
docker image prune -f >/dev/null

echo "Deployed tag: ${GOZIPP_IMAGE_TAG}"
$COMPOSE ps --format 'table {{.Name}}\t{{.Status}}'
docker stats --no-stream --format 'table {{.Name}}\t{{.MemUsage}}'

echo
if [ ! -f data/nginx-tls/gozipp-ssl.conf ]; then
  echo "HTTPS is not configured yet. Run once: bash scripts/aws/setup-tls.sh"
fi
echo "Database migrations (run once per release after DB is healthy):"
echo "  npm --prefix packages/api run migration:public:run"
echo "  npm --prefix packages/api run migration:pricing:run"
echo "  npm --prefix packages/api run migration:hospital:run"
echo "Nightly DB backup (install once, server time is UTC):"
echo "  (crontab -l 2>/dev/null; echo '15 19 * * * cd $(pwd) && bash scripts/aws/backup-db.sh >> /var/log/gozipp-backup.log 2>&1') | crontab -"
echo "Daily certificate renewal (install once):"
echo "  (crontab -l 2>/dev/null; echo '15 3 * * * cd $(pwd) && bash scripts/aws/renew-tls.sh >> /var/log/gozipp-tls.log 2>&1') | crontab -"
