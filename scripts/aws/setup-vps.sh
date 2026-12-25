#!/usr/bin/env bash
# One-time host preparation for the GOZIPP AWS Web Hosting (M-Growth) server.
# Tested on Ubuntu 22.04/24.04 and Amazon Linux 2023. Run as root: sudo bash scripts/aws/setup-vps.sh
#
# Installs Docker + compose plugin + git, adds 2 GB swap (the 2 GB plan is tight for
# Node + Postgres + Redis), configures Docker log rotation, and (on Ubuntu) opens
# only SSH/HTTP/HTTPS in ufw. Safe to re-run: every step is idempotent.
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Run as root: sudo bash $0" >&2
  exit 1
fi

if command -v apt-get >/dev/null 2>&1; then
  PKG_MGR="apt"
elif command -v dnf >/dev/null 2>&1; then
  PKG_MGR="dnf"
else
  echo "Unsupported OS: neither apt-get nor dnf found" >&2
  exit 1
fi

echo "==> Detected package manager: ${PKG_MGR}"
echo "==> Installing base packages & Docker Engine"
if [ "$PKG_MGR" = "apt" ]; then
  apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ca-certificates curl gnupg ufw git >/dev/null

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
else
  # Amazon Linux 2023 preinstalls curl-minimal; do not install curl (package conflict).
  dnf install -y -q ca-certificates git docker cronie
  systemctl enable --now docker
  systemctl enable --now crond || true
  echo "docker installed: $(docker --version)"

  if ! docker compose version >/dev/null 2>&1; then
    echo "==> Installing Docker Compose v2 CLI plugin"
    mkdir -p /usr/local/lib/docker/cli-plugins
    ARCH="$(uname -m)"
    COMPOSE_VER="${DOCKER_COMPOSE_VERSION:-v2.32.4}"
    curl -fsSL "https://github.com/docker/compose/releases/download/${COMPOSE_VER}/docker-compose-linux-${ARCH}" \
      -o /usr/local/lib/docker/cli-plugins/docker-compose
    chmod 755 /usr/local/lib/docker/cli-plugins/docker-compose
  fi
  echo "docker compose installed: $(docker compose version)"
fi

if [ -n "${SUDO_USER:-}" ] && id "$SUDO_USER" >/dev/null 2>&1; then
  echo "==> Granting Docker access and /opt/gozipp ownership to ${SUDO_USER}"
  usermod -aG docker "$SUDO_USER"
  mkdir -p /opt/gozipp
  chown "$SUDO_USER:$SUDO_USER" /opt/gozipp
fi

echo "==> Configuring 2 GB swap"
if swapon --show | grep -q .; then
  echo "swap already active:"
  swapon --show
else
  if [ ! -f /swapfile ]; then
    fallocate -l 2G /swapfile 2>/dev/null || dd if=/dev/zero of=/swapfile bs=1M count=2048
    chmod 600 /swapfile
    mkswap /swapfile >/dev/null
  fi
  if ! swapon /swapfile 2>/dev/null; then
    rm -f /swapfile
    dd if=/dev/zero of=/swapfile bs=1M count=2048
    chmod 600 /swapfile
    mkswap /swapfile >/dev/null
    swapon /swapfile
  fi
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  echo 'vm.swappiness=10' > /etc/sysctl.d/99-gozipp.conf
  sysctl -q -p /etc/sysctl.d/99-gozipp.conf
  echo "swap enabled"
fi

echo "==> Configuring firewall"
if [ "$PKG_MGR" = "apt" ]; then
  ufw --force default deny incoming >/dev/null
  ufw --force default allow outgoing >/dev/null
  ufw allow 22/tcp >/dev/null
  ufw allow 80/tcp >/dev/null
  ufw allow 443/tcp >/dev/null
  ufw --force enable >/dev/null
  ufw status | head -5
else
  echo "Amazon Linux / Lightsail detected: manage ports 22/tcp, 80/tcp, 443/tcp in the AWS Lightsail Networking Firewall Console."
fi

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
