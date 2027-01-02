# Environment Variable Matrix

Use this as the single source of truth when moving GOZIPP from local dev to staging and production.

## Backend API

| Variable | Local Dev | Render Staging | Production | Notes |
|---|---:|---:|---:|---|
| `NODE_ENV` | `development` | `production` | `production` | Must be `production` outside local dev |
| `PORT` | `3000` | `10000` or Render-assigned | Render-assigned | Render injects the runtime port |
| `DB_HOST` | local Postgres | staging Postgres | prod Postgres | Source of truth for all writes |
| `DB_PORT` | `5432` | managed DB port | managed DB port |  |
| `DB_USER` | local user | staging user | prod user |  |
| `DB_PASSWORD` | local password | staging password | prod password |  |
| `DB_NAME` | local DB | staging DB | prod DB |  |
| `REDIS_URL` | local Redis | staging Redis | prod Redis | Used for OTP/session state |
| `JWT_SECRET` | dev secret | long random secret | long random secret | Never use placeholder; min 64 chars (boot check) |
| `WALLET_SECRET` | dev secret | long random secret | long random secret | Keep separate from JWT; missing = boot fails in production |
| `PIN_PEPPER` | dev pepper | long random secret | long random secret | Min 32 chars; missing = boot fails in production |
| `ALLOWED_ORIGINS` | localhost origins | staging frontend origins | prod frontend origins | Comma-separated |
| `COOKIE_DOMAIN` | empty | staging domain | prod domain | Empty is fine for localhost |
| `FRONTEND_URL` | localhost frontend | staging frontend | prod frontend | Used in redirects and links |
| `THAIBULKSMS_APP_KEY` | test key | real staging key | real prod key | Real SMS provider credentials |
| `THAIBULKSMS_APP_SECRET` | test secret | real staging secret | real prod secret |  |
| `SMS_API_URL` | provider endpoint | provider endpoint | provider endpoint | Usually same URL |
| `SMS_SENDER_ID` | test sender | approved staging sender | approved prod sender | Must match provider approval |
| `SEED_DEMO_DATA` | `true` if needed | `false` | `false` | Keep off for real validation |
| `ALLOW_TEST_OTP` | `true` only in local dev | `false` | `false` | Must never be enabled in production |
| `ALLOW_REGISTRATION_WITHOUT_OTP` | `false` | `false` | `false` | Should stay false for Phase 1 |
| `LINE_CHANNEL_ID` | optional | if used | if used | Only if LINE auth is active |
| `LINE_CHANNEL_SECRET` | optional | if used | if used |  |
| `LINE_CALLBACK_URL` | local callback | staging callback | prod callback | Must match provider config |
| `GOOGLE_CLIENT_ID` | optional | if used | if used |  |
| `GOOGLE_CLIENT_SECRET` | optional | if used | if used |  |
| `GOOGLE_CALLBACK_URL` | local callback | staging callback | prod callback |  |
| `LOCAL_AI_URL` | local Ollama | optional | optional | Not required for Phase 1 go-live |
| `AWS_*` | local test only | optional | optional | Needed later for uploads |
| `GOOGLE_MAPS_API_KEY` | optional | if used | if used |  |

## Passenger frontend

| Variable | Local Dev | Render Staging | Production | Notes |
|---|---:|---:|---:|---|
| `NEXT_PUBLIC_API_URL` | localhost API | Render API URL | prod API URL | Must point to backend staging/prod |
| `NEXT_PUBLIC_SOCKET_URL` | localhost API | Render API URL | prod API URL | Keep aligned with backend |
| `NEXT_PUBLIC_APP_URL` | localhost frontend | staging frontend | prod frontend | Used in metadata and links |
| `NEXT_PUBLIC_USE_REAL_SOCKET` | `true` or `false` | `true` | `true` | For Phase 1, keep real socket |
| `NEXT_PUBLIC_ALLOW_REGISTRATION_WITHOUT_OTP` | `false` | `false` | `false` | Do not enable for go live |
| `NEXT_PUBLIC_SUPABASE_URL` | local or staging | staging | prod | Required if client uses Supabase |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | local or staging | staging | prod | Required if client uses Supabase |
| `NEXT_PUBLIC_GOOGLE_MAPS_KEY` | optional | if used | if used |  |

## Driver frontend

| Variable | Local Dev | Render Staging | Production | Notes |
|---|---:|---:|---:|---|
| `NEXT_PUBLIC_API_URL` | localhost API | Render API URL | prod API URL | Must match backend |
| `NEXT_PUBLIC_SOCKET_URL` | localhost API | Render API URL | prod API URL | Must match backend |
| `NEXT_PUBLIC_APP_URL` | localhost frontend | staging frontend | prod frontend |  |
| `NEXT_PUBLIC_USE_REAL_SOCKET` | `true` or `false` | `true` | `true` | Keep real socket on in staging/prod |
| `NEXT_PUBLIC_SUPABASE_URL` | local or staging | staging | prod | Required if client uses Supabase |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | local or staging | staging | prod | Required if client uses Supabase |

## Admin frontend

| Variable | Local Dev | Render Staging | Production | Notes |
|---|---:|---:|---:|---|
| `NEXT_PUBLIC_API_URL` | localhost API | Render API URL | prod API URL |  |
| `NEXT_PUBLIC_SOCKET_URL` | localhost API | Render API URL | prod API URL |  |
| `NEST_API_URL` | localhost Nest API | Render API URL | prod API URL | Server-side base URL for admin API routes; missing = localhost fallback |
| `JWT_SECRET` | dev secret | same as backend | same as backend | Admin Next.js routes verify the same JWT signature |
| `NEXT_PUBLIC_ALLOW_REGISTRATION_WITHOUT_OTP` | `false` | `false` | `false` | Keep off |
| `ALLOW_TEST_OTP` | `true` only in dev | `false` | `false` | Keep off outside dev |

## Off-route detection (backend tuning)

| Variable | Default | Notes |
|---|---:|---|
| `OFF_ROUTE_BASE_METERS` | `700` | Minimum corridor width for short trips (100–5000) |
| `OFF_ROUTE_MAX_METERS` | `2500` | Hard cap for the adaptive corridor, 10% of trip length (500–10000) |
| `OFF_ROUTE_MIN_PINGS` | `3` | Consecutive out-of-corridor pings required before alerting (1–20) |
| `OFF_ROUTE_MIN_SECONDS` | `15` | Minimum seconds outside the corridor before alerting (0–300) |
| `OFF_ROUTE_COOLDOWN_SEC` | `120` | Minimum gap between repeated OFF_ROUTE alerts (30–3600) |

## Build-time variables (container images)

Next.js compiles server rewrites and every `NEXT_PUBLIC_*` value into the bundle, so these must be supplied when the image is built (GitHub Actions variables or `docker compose build --build-arg`). Setting them only at runtime has no effect.

| Variable | Consumed by | Default in Dockerfile | Notes |
|---|---|---|---|
| `NEXT_PUBLIC_API_URL` | passenger, admin, driver | none (build fails) | Must be a browser-reachable URL, e.g. `https://api.gozipp.app` |
| `NEST_API_URL` | passenger, admin | `http://gozipp-api:3000` | Internal Docker DNS for `/api/v1/*` rewrites; baked into `.nxt/routes-manifest.json` |
| `NEXT_PUBLIC_SOCKET_URL` | passenger, driver | falls back to `NEXT_PUBLIC_API_URL` | Socket.IO endpoint |
| `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_PRIVACY_URL`, `NEXT_PUBLIC_TERMS_URL` | passenger, driver | `https://gozipp.app/...` | Metadata, share links, legal links |
| `NEXT_PUBLIC_DRIVER_APP_URL` | passenger | `https://drive.gozipp.app` | Driver app switch link |
| `NEXT_PUBLIC_PASSENGER_URL` | admin | `https://gozipp.app` | Cross-app links |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | all web apps | empty | Optional while media goes through the Nest `/upload` endpoints |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | passenger, driver | empty | CAPTCHA disabled when empty |
| `NEXT_PUBLIC_FIREBASE_VAPID_KEY` | passenger, driver, admin | empty | Web push disabled when empty; disaster push (citizen/team/desk) needs it in all three |
| `FIREBASE_SERVICE_ACCOUNT_JSON` / `FIREBASE_SERVICE_ACCOUNT_PATH` | api | empty | Required for the API to send push; without it disaster push is a no-op and socket + inbox still work |
| `DISASTER_PUSH_ENABLED` | api | unset | Set `false` to disable disaster Web Push without touching the code |
| `NEXT_PUBLIC_OTP_PROVIDER` | passenger, driver | `firebase` | Keep `firebase` in production |

`.dockerignore` excludes `**/.env*`, so secrets can never leak into an image through `COPY . .`.

## TLS (nginx + certbot on the same server)

| Variable | Required | Notes |
|---|---|---|
| `TLS_EMAIL` | yes | Let's Encrypt contact address for expiry warnings |
| `TLS_DOMAINS` | yes | Comma-separated SAN list; the first entry is the primary (`data/letsencrypt/live/<primary>`) |
| `TLS_STAGING` | no | `true` while testing, to avoid Let's Encrypt rate limits |

- `scripts/aws/setup-tls.sh` issues the certificate with the HTTP-01 webroot challenge, writes `data/nginx-tls/gozipp-ssl.conf` from `nginx/tls/gozipp-ssl.conf.example`, then reloads nginx.
- `scripts/aws/renew-tls.sh` runs `certbot renew` and reloads nginx; install it as a daily cron job.
- `data/letsencrypt`, `data/certbot-webroot` and `data/nginx-tls` are gitignored host directories bind-mounted into the gateway container.
- Port 80 only serves ACME challenges and redirects to HTTPS (except `/health`, which stays reachable for ALB target groups).
- `ALERT_WEBHOOK_URL` (optional, secret) is the staff chat: Telegram `https://api.telegram.org/bot<TOKEN>/sendMessage?chat_id=<ID>`, or a Discord / Slack / Google Chat webhook. Used by `scripts/aws/verify-deploy.sh --alert` (outage, disk, backup) and by the API (`common/ops-alert.ts`: staff lockout, reused session, role or receiving-account change, 10 server errors in 5 minutes).
- `GATEWAY_BIND` (optional, default `127.0.0.1`) is where nginx publishes 80/443. Visitors come through the Cloudflare tunnel; `0.0.0.0` reopens the direct way in.
- `BACKUP_CERT_FILE` (optional, recommended) is the certificate `scripts/aws/backup-db.sh` encrypts for; `make-backup-key.sh` sets it from the owner's computer, where the private key stays. Without it backups are uploaded unencrypted, with a warning. `.env.backup` (written by `setup-backup-bucket.sh`, never given to a container) names the separate backup bucket and its key.

## Container sizing (docker-compose.aws.yml)

| Variable | Default | Notes |
|---|---|---|
| `API_MEM_LIMIT` | `448M` | NestJS + Socket.IO container |
| `PASSENGER_MEM_LIMIT` / `ADMIN_MEM_LIMIT` | `256M` each | Next.js SSR containers |
| `DB_MEM_LIMIT` | `320M` | PostgreSQL + PostGIS |
| `REDIS_MEM_LIMIT` | `96M` | pub/sub adapter plus route/cache keys |
| `DRIVER_MEM_LIMIT` / `GATEWAY_MEM_LIMIT` | `48M` each | static nginx and reverse proxy |
| `API_NODE_OPTIONS` | `--max-old-space-size=320` | V8 heap for the API |
| `WEB_NODE_OPTIONS` | `--max-old-space-size=160` | V8 heap for both Next.js apps |

Defaults total 1,472 MB, sized for the 2 GB plan. Keep the sum under ~75 % of
physical RAM; raise the limits and heap sizes together on a 4 GB plan.

## Rules

- Any variable named `ALLOW_*` should default to `false` outside local development.
- Any credential placeholder must be replaced before staging.
- If a variable is required by production boot checks, do not deploy without it.
- Backend boot fails in production when `DB_*`, `REDIS_URL`, `JWT_SECRET`, `WALLET_SECRET`, `PIN_PEPPER` or `ALLOWED_ORIGINS` is missing; `JWT_SECRET` must be >= 64 chars and `PIN_PEPPER` >= 32 chars.
- `NEST_API_URL` does not block API boot, but a missing value fails the admin image build and makes the passenger image proxy `/api/v1/*` to a dead host.
- Phase 1 should never depend on mock OTP or registration bypass in staging or production.
- `ALLOWED_ORIGINS` in production must list the HTTPS origins (`https://gozipp.app`, `https://admin.gozipp.app`, `https://driver.gozipp.app`), matching `TLS_DOMAINS`.

