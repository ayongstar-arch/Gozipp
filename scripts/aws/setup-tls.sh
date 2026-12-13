#!/usr/bin/env bash
# Issue the first Let's Encrypt certificate (HTTP-01 webroot) and enable HTTPS.
# Run once after the first deploy, from the repository root:
#   bash scripts/aws/setup-tls.sh
#
# Requires in .env:
#   TLS_EMAIL=ops@gozipp.app
#   TLS_DOMAINS=gozipp.app,www.gozipp.app,api.gozipp.app,admin.gozipp.app,driver.gozipp.app
#   TLS_STAGING=false        # set true while testing to avoid rate limits
#
# DNS for every domain must already point at this server, and port 80 must be
# open (setup-vps.sh opens it).
set -euo pipefail
cd "$(dirname "$0")/../.."

[ -f .env ] || { echo "Missing .env" >&2; exit 1; }
get_env() { grep -E "^$1=" .env | tail -1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' -e 's/[[:space:]]*#.*//'; }

TLS_EMAIL="$(get_env TLS_EMAIL)"
TLS_DOMAINS="$(get_env TLS_DOMAINS)"
TLS_DOMAINS="${TLS_DOMAINS:-gozipp.app,www.gozipp.app,api.gozipp.app,admin.gozipp.app,driver.gozipp.app}"
TLS_STAGING="$(get_env TLS_STAGING)"; TLS_STAGING="${TLS_STAGING:-false}"

[ -n "$TLS_EMAIL" ] || { echo "Set TLS_EMAIL in .env" >&2; exit 1; }
PRIMARY="${TLS_DOMAINS%%,*}"

COMPOSE="docker compose -f docker-compose.aws.yml"
mkdir -p data/letsencrypt data/certbot-webroot data/nginx-tls

echo "==> Validating the nginx configuration"
docker run --rm \
  -v "$PWD/nginx/nginx.conf:/etc/nginx/nginx.conf:ro" \
  -v "$PWD/nginx/conf.d:/etc/nginx/conf.d:ro" \
  -v "$PWD/data/letsencrypt:/etc/letsencrypt:ro" \
  -v "$PWD/data/certbot-webroot:/var/www/certbot:ro" \
  -v "$PWD/data/nginx-tls:/etc/nginx/tls:ro" \
  nginx:alpine nginx -t

echo "==> Starting the gateway on port 80 (ACME challenges only, no TLS yet)"
$COMPOSE up -d gozipp-gateway

echo "==> Requesting certificate for: ${TLS_DOMAINS}"
domain_args=()
IFS=',' read -r -a domains <<< "$TLS_DOMAINS"
for d in "${domains[@]}"; do domain_args+=(-d "$d"); done

extra=()
if [ "$TLS_STAGING" = "true" ]; then
  echo "    (staging mode - the certificate will not be trusted by browsers)"
  extra+=(--staging)
fi

docker run --rm \
  -v "$PWD/data/letsencrypt:/etc/letsencrypt" \
  -v "$PWD/data/certbot-webroot:/var/www/certbot" \
  certbot/certbot certonly --webroot -w /var/www/certbot \
  "${domain_args[@]}" \
  --email "$TLS_EMAIL" --agree-tos --no-eff-email \
  --non-interactive --keep-until-expiring "${extra[@]}"

echo "==> Enabling HTTPS server blocks from nginx/tls/gozipp-ssl.conf.example"
sed -e "s|@TLS_CERT_DIR@|/etc/letsencrypt/live/${PRIMARY}|g" \
    -e "s|@PRIMARY_DOMAIN@|${PRIMARY}|g" \
    nginx/tls/gozipp-ssl.conf.example > data/nginx-tls/gozipp-ssl.conf

$COMPOSE exec -T gozipp-gateway nginx -t
$COMPOSE exec -T gozipp-gateway nginx -s reload

echo
echo "HTTPS is live for: ${TLS_DOMAINS}"
echo "Check: curl -I https://${PRIMARY}"
echo "Renewal (daily cron): 15 3 * * * cd $(pwd) && bash scripts/aws/renew-tls.sh >> /var/log/gozipp-tls.log 2>&1"
