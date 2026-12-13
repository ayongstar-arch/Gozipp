#!/usr/bin/env bash
# Renew the Let's Encrypt certificate and reload nginx. Safe to run daily:
# certbot only renews when the certificate is close to expiry.
#
# Install the cron entry once (server time is UTC):
#   (crontab -l 2>/dev/null; echo '15 3 * * * cd /opt/gozipp && bash scripts/aws/renew-tls.sh >> /var/log/gozipp-tls.log 2>&1') | crontab -
set -euo pipefail
cd "$(dirname "$0")/../.."

COMPOSE="docker compose -f docker-compose.aws.yml"

docker run --rm \
  -v "$PWD/data/letsencrypt:/etc/letsencrypt" \
  -v "$PWD/data/certbot-webroot:/var/www/certbot" \
  certbot/certbot renew --webroot -w /var/www/certbot --quiet

# Reloading is graceful and cheap, so it runs even when nothing was renewed.
$COMPOSE exec -T gozipp-gateway nginx -t >/dev/null
$COMPOSE exec -T gozipp-gateway nginx -s reload
echo "$(date -u +%FT%TZ) certificate check finished"
