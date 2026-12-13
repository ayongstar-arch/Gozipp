#!/usr/bin/env bash
# One-time host preparation for the GOZIPP AWS Web Hosting (M-Growth) server.
# Tested on Ubuntu 22.04/24.04. Run as root: sudo bash scripts/aws/setup-vps.sh
#
# Installs Docker + compose plugin, adds 2 GB swap (the 2 GB plan is tight for
# Node + Postgres + Redis), and opens only SSH/HTTP/HTTPS in the firewall.
# Safe to re-run: every step is idempotent.
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Run as root: sudo bash $0" >&2
  exit 1
fi

echo "==> Installing base packages"
apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ca-certificates curl gnupg ufw >/dev/null

echo "==> Installing Docker Engine + compose plugin"
if command -v docker >/dev/null 2>&1; then
  echo "docker already installed: $(docker --version)"
else
  curl -fsSL https://get.docker.com | sh
fi
systemctl enable --now docker

if ! docker compose version >/dev/null 2>&1; then
  echo "docker compose plugin missing; installing from the apt repo"
  apt-get install -y -qq docker-compose-plugin >/dev/null
fi

echo "==> Configuring 2 GB swap"
if swapon --show | grep -q .; then
  echo "swap already active:"
  swapon --show
else
  if [ ! -f /swapfile ]; then
    fallocate -l 2G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=2048
    chmod 600 /swapfile
    mkswap /swapfile >/dev/null
  fi
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  echo 'vm.swappiness=10' > /etc/sysctl.d/99-gozipp.conf
  sysctl -q -p /etc/sysctl.d/99-gozipp.conf
  echo "swap enabled"
fi

echo "==> Configuring firewall"
ufw --force default deny incoming >/dev/null
ufw --force default allow outgoing >/dev/null
ufw allow 22/tcp >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw --force enable >/dev/null
ufw status | head -5

echo "==> Docker log rotation (protects the 60 GB disk)"
mkdir -p /etc/docker
if [ ! -f /etc/docker/daemon.json ]; then
  cat > /etc/docker/daemon.json <<'JSON'
{
  "log-driver": "json-file",
  "log-opts": { "max-size": "10m", "max-file": "3" }
}
JSON
  systemctl restart docker
  echo "daemon.json written and Docker restarted"
else
  echo "/etc/docker/daemon.json already exists; leaving it untouched"
fi

echo
echo "Done. Next steps:"
echo "  1. docker login ghcr.io -u <github-user>   (token with read:packages)"
echo "  2. cp .env.example .env && edit production values"
echo "  3. bash scripts/aws/deploy.sh"
