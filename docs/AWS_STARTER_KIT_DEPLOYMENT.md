# GOZIPP on AWS Starter Kits (Web Hosting + Object Storage, M-Growth)

> คู่มือ deploy จริงบนเครื่องเดียว (Docker Compose) — เอกสารนี้แทนที่ฉบับก่อนที่อ้าง RDS/ElastiCache ซึ่งไม่ได้ใช้

## Confirmed plan

| Item | Value |
|---|---|
| Web Hosting (M-Growth) | 2 vCPU, 2 GB RAM, 60 GB SSD, 3 TB transfer, public IPv4 |
| Object Storage (M-Growth) | two buckets: public media + private KYC |
| Growth path | 4 GB plan when SSR/PostGIS load rises — see §11 |

Everything runs on that single instance (plus 2 GB swap).
Images are built in GitHub Actions and pulled from GHCR; the server never builds.

```
Internet
  │
  ▼
nginx (gozipp-gateway)  :80 ACME + redirect,  :443 TLS termination, HTTP/2, WebSocket
  ├── gozipp-passenger :3000   Next.js SSR (gozipp.app, www)
  ├── gozipp-driver    :3000   static export served by nginx (driver.gozipp.app)
  ├── gozipp-admin     :3000   Next.js + API routes (admin.gozipp.app)
  └── gozipp-api       :3000   NestJS + Socket.IO (api.gozipp.app)
        ├── gozipp-db    postgis/postgis:15 (pgdata volume)
        └── gozipp-redis redis:7 (pub/sub for the Socket.IO adapter)
```

Object Storage (S3) holds media and KYC documents; it never hosts the web apps.

## 1. Build images (GitHub Actions)

Set these repository variables once (Settings → Secrets and variables → Actions → Variables):

| Variable | Example |
|---|---|
| `NEXT_PUBLIC_API_URL` | `https://api.gozipp.app` |
| `NEXT_PUBLIC_SOCKET_URL` | `https://api.gozipp.app` |
| `NEXT_PUBLIC_APP_URL` | `https://gozipp.app` |
| `NEXT_PUBLIC_DRIVER_APP_URL` | `https://driver.gozipp.app` |
| `NEXT_PUBLIC_PASSENGER_URL` | `https://gozipp.app` |
| `NEXT_PUBLIC_PRIVACY_URL` / `NEXT_PUBLIC_TERMS_URL` | `https://gozipp.app/privacy` / `/terms` |
| `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` | optional |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | optional |
| `NEXT_PUBLIC_FIREBASE_VAPID_KEY` | optional |
| `NEST_API_URL` | `http://gozipp-api:3000` (internal Docker DNS) |

Then run the `build-images` workflow (`workflow_dispatch`). It pushes
`ghcr.io/<owner>/gozipp-{api,passenger,admin,driver}:latest` and `:<sha>`.

> Why build args: Next.js compiles server rewrites and `NEXT_PUBLIC_*` into the
> bundle. Passing them only at runtime has no effect — see `ENVIRONMENT_MATRIX.md`.

## 2. Prepare the host (once)

```bash
sudo bash scripts/aws/setup-vps.sh     # Docker, 2 GB swap, ufw 22/80/443, log rotation
docker login ghcr.io -u <github-user>  # token with read:packages
```

## 3. Configure `.env` (once)

```bash
cp .env.example .env
```

Mandatory changes from the example:

| Key | Production value |
|---|---|
| `NODE_ENV` | `production` |
| `DB_HOST` / `DB_PORT` | `gozipp-db` / `5432` |
| `REDIS_URL` | `redis://:<REDIS_PASSWORD>@gozipp-redis:6379` |
| `JWT_SECRET` | random, **>= 64 chars** |
| `PIN_PEPPER` | random, **>= 32 chars** |
| `WALLET_SECRET` | random |
| `ALLOWED_ORIGINS` | `https://gozipp.app,https://admin.gozipp.app,https://driver.gozipp.app` |
| `TLS_EMAIL`, `TLS_DOMAINS` | `ops@gozipp.app`, `gozipp.app,www.gozipp.app,api.gozipp.app,admin.gozipp.app,driver.gozipp.app` |
| `AWS_*`, `AWS_S3_BUCKET`, `AWS_S3_PRIVATE_BUCKET` | credentials + two distinct buckets |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | single-line service-account JSON (no files are mounted into the container) |

`deploy.sh` refuses to run while `NODE_ENV=development`, `ALLOW_TEST_OTP=true`,
`ALLOW_REGISTRATION_WITHOUT_OTP=true`, `MOCK_SMS=true` or `SEED_DEMO_DATA=true`.
`ADMIN_SEED_*` must be cleared after the first login and MFA enrolment.

## 4. Deploy

```bash
bash scripts/aws/deploy.sh            # latest
bash scripts/aws/deploy.sh <git-sha>  # pin / roll back
```

The script validates `.env`, creates `data/{letsencrypt,certbot-webroot,nginx-tls}`,
pulls images, starts the stack and prints container memory usage.

PostgreSQL/PostGIS and Redis run as containers with memory limits sized for 2 GB.
PostGIS is required (`postgis/postgis:15-3.4-alpine`) — the API uses spatial
queries (`ST_*`) for zones and route checking.

## 5. Object storage

```bash
bash scripts/aws/setup-storage.sh
```

Creates the public media bucket (public read + CORS) and the private KYC bucket
(public access blocked, AES256, versioning, 30-day expiry for `backups/db/`).

## 6. HTTPS

DNS for every name in `TLS_DOMAINS` must resolve to the server before this step.

```bash
bash scripts/aws/setup-tls.sh
```

The script validates the nginx config in a throwaway container, starts the
gateway on port 80, requests the SAN certificate with the HTTP-01 webroot
challenge, writes `data/nginx-tls/gozipp-ssl.conf` from
`nginx/tls/gozipp-ssl.conf.example` and reloads nginx.

Port 80 afterwards only serves `/.well-known/acme-challenge/` and `/health`;
everything else redirects to HTTPS.

## 7. Scheduled jobs

```bash
# nightly database backup to the private bucket (19:15 UTC = 02:15 Asia/Bangkok)
(crontab -l 2>/dev/null; echo '15 19 * * * cd <repo> && bash scripts/aws/backup-db.sh >> /var/log/gozipp-backup.log 2>&1') | crontab -

# certificate renewal (certbot only renews when due)
(crontab -l 2>/dev/null; echo '15 3 * * * cd <repo> && bash scripts/aws/renew-tls.sh >> /var/log/gozipp-tls.log 2>&1') | crontab -

# health monitoring every 5 minutes (optional ALERT_WEBHOOK_URL in .env)
(crontab -l 2>/dev/null; echo '*/5 * * * * cd <repo> && bash scripts/aws/verify-deploy.sh --alert >> /var/log/gozipp-health.log 2>&1') | crontab -
```

Restore drill: `bash scripts/aws/restore-db.sh s3://<private-bucket>/backups/db/<file>.sql.gz`

## 8. Verify

```bash
bash scripts/aws/verify-deploy.sh
```

Checks container count, HTTP→HTTPS redirect, passenger/admin/driver pages,
`/api/v1/health`, the Socket.IO handshake and certificate expiry.

## 9. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Images call `localhost` / Railway URL | build args missing when the image was built | set the GitHub variables and rebuild |
| `nginx: [emerg] cannot load certificate` | 443 blocks enabled before issuance | re-run `setup-tls.sh`; `nginx -t` runs first |
| ALB target unhealthy | health check path/port | use `/health` on port 80 or `/api/v1/health` directly on the API |
| 502 on API host | API container restarting (boot checks) | `docker compose -f docker-compose.aws.yml logs gozipp-api` |
| WebSocket fails behind HTTPS | proxy headers | gateway already sets `Upgrade`/`Connection`; check the browser uses `wss://` |
| OOM kills | 2 GB is tight | `docker stats`, keep Next heaps at 160 MB, consider a 4 GB plan |
| API crash-loops with `Missing required production environment variables: AWS_*` | storage credentials absent | set `AWS_*` and both bucket names; otherwise uploads would be written to container disk and lost on the next deploy |

## 10. Known limits

- The whole stack fits in ~1.5 GB; SSR spikes are the main OOM risk. Monitor `docker stats`.
- `docker compose up -d` causes a few seconds of downtime per web container.
- Two auth stacks (Next.js admin API routes + Nest) still exist.
- Certificates live in `./data/letsencrypt` on the instance — include that folder in host-level snapshots.

## 11. Growing to a 4 GB plan

Every container limit is env-driven (`*_MEM_LIMIT`, `API_NODE_OPTIONS`,
`WEB_NODE_OPTIONS`), so moving up a plan needs no compose edit. Add to `.env`
and re-run `scripts/aws/deploy.sh`:

```
API_MEM_LIMIT=768M
PASSENGER_MEM_LIMIT=448M
ADMIN_MEM_LIMIT=384M
DB_MEM_LIMIT=768M
API_NODE_OPTIONS=--max-old-space-size=640
WEB_NODE_OPTIONS=--max-old-space-size=320
```

Defaults (2 GB plan): API 448 MB / heap 320 MB, passenger+admin 256 MB each /
heap 160 MB, DB 320 MB, Redis 96 MB, driver+gateway 48 MB each — 1,472 MB in
total. Keep the sum of limits under ~75 % of physical RAM.
