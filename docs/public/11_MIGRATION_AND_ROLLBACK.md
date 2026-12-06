# GOZIPP Public Architecture R1.0 — Migration & Rollback Plan

**Document ID:** `GOZIPP-PUBLIC-R1.0-MIGRATION-ROLLBACK`  
**Version:** R1.0  
**Migration Tracking Table:** `typeorm_public_migrations` (Isolated from `DatabaseMigrationService`)  
**Resolves Risks:** `R1` (No Rollback on Boot DDL), `R7` (Deployment Blast Radius), `R8` (MOTO Regression Gate)

---

## 1. Strict Separation from Legacy Boot-Time DDL (`R1`)

Stage 0 established that existing schemas run via `DatabaseMigrationService.onModuleInit()` using `IF NOT EXISTS` queries with no `down()` rollback path. **GOZIPP Public MUST NOT add any DDL statements to `database-migration.service.ts`.**

Instead, Stage 2 introduces an isolated TypeORM CLI migration pipeline:
- Separate datasource file: `packages/api/database/public-migration.datasource.ts`
- Dedicated migrations directory: `packages/api/database/migrations-public/`
- Dedicated history table: `typeorm_public_migrations` (completely independent so TypeORM never touches existing tables)
- Explicit `npm` scripts (to be added in Stage 2):
  - `npm run migration:public:run -w @gozipp/api`
  - `npm run migration:public:revert -w @gozipp/api`
  - `npm run migration:public:show -w @gozipp/api`

---

## 2. Pre-Migration Baseline Gate (Mandatory Before `M001`)

Because 13 legacy tables are only defined in boot-time SQL and live schema dumps were not available in Stage 0, Stage 2 **cannot execute `M001`** until an operator runs on staging/production:

```bash
pg_dump --schema-only --no-owner "$DATABASE_URL" > docs/public/baseline_staging_schema.sql
```

Verification checklist against `baseline_staging_schema.sql`:
1. Confirm `CREATE EXTENSION IF NOT EXISTS postgis;` is already active in target schema.
2. Confirm `passengers.id` is `UUID PRIMARY KEY`.
3. Confirm none of the 15 `public_*` table names collide with existing tables in the live database.

---

## 3. Versioned Migration Sequence (`M001` – `M005`)

All migrations run inside single-transaction DDL blocks where PostgreSQL supports transactional DDL. Forward (`up`) and reverse (`down`) paths are strictly paired:

| Order | Migration Class | `up()` Scope | `down()` Revert Order | Lock / Zero-Downtime Impact |
|---|---|---|---|---|
| **M001** | `M001_CreatePublicOrganizationsAndTenancy` | Creates `public_organizations`, `public_org_members`, `public_citizen_memberships`, `public_audit_logs` + indexes | `DROP TABLE` in reverse FK order (`public_audit_logs`, `public_citizen_memberships`, `public_org_members`, `public_organizations`) | Zero locks on existing tables (new tables only) |
| **M002** | `M002_CreatePublicSpatialZonesAndRoutes` | Creates `public_service_areas`, `public_shuttle_routes`, `public_shuttle_stops` + PostGIS `GIST` indexes | `DROP TABLE public_shuttle_stops`, `public_shuttle_routes`, `public_service_areas` | Zero locks on existing tables |
| **M003** | `M003_CreatePublicProvidersAndFleet` | Creates `public_providers`, `public_vehicles`, `public_vehicle_documents`, `public_provider_shifts` + partial shift index | `DROP TABLE public_provider_shifts`, `public_vehicle_documents`, `public_vehicles`, `public_providers` | Zero locks on existing tables |
| **M004** | `M004_CreatePublicRequestsAndDispatch` | Creates `public_service_requests`, `public_dispatch_offers`, `public_provider_active_assignments`, `public_emergency_handoff_logs` + partial offer expiry index | `DROP TABLE public_emergency_handoff_logs`, `public_provider_active_assignments`, `public_dispatch_offers`, `public_service_requests` | Brief metadata `ACCESS SHARE` on `passengers(id)` when creating FK |
| **M005** | `M005_EnablePublicRowLevelSecurity` | Runs `ENABLE ROW LEVEL SECURITY` & `FORCE ROW LEVEL SECURITY` + `CREATE POLICY tenant_isolation_*` on all 13 tenant-scoped `public_*` tables | `DROP POLICY` + `DISABLE ROW LEVEL SECURITY` on each table | Instantaneous on empty/new `public_*` tables |

> **FK Lock Safety on `M004` (`passengers(id)`):** Run `M004` during low-traffic maintenance window or create FKs to `passengers(id)` using `NOT VALID` + `VALIDATE CONSTRAINT` so `passengers` table writes are not blocked during constraint validation.

---

## 4. Expand / Contract Rollout Order

1. **Step 1 (Database Expand)**: Deploy migration scripts `M001`–`M005` while old API continues running (`NetworkModule` not yet deployed; `NETWORK_PUBLIC_ENABLED` unused).
2. **Step 2 (API Dark Launch)**: Deploy NestJS API containing `NetworkModule` with **`NETWORK_PUBLIC_ENABLED=false`**. Run MOTO & TAXI regression gate (`npm run test:otp -w @gozipp/api && npm run test:stages -w @gozipp/api`) + smoke check `/api/v1/health`.
3. **Step 3 (Pilot Seed & Internal Verify)**: `SUPER_ADMIN` creates Pilot Organization #1 (`is_active=true`) and flips `NETWORK_PUBLIC_ENABLED=true` on staging for E2E verification.
4. **Step 4 (Citizen UI Feature Flag)**: Enable `NEXT_PUBLIC_NETWORK_PUBLIC_ENABLED=true` in `apps/web-passenger` and `apps/web-admin` for pilot rollout.

---

## 5. Three-Tier Rollback Playbook

```mermaid
flowchart LR
    INCIDENT["Incident Detected in Public Network\n(Bug, Tenant Leak, or Resource Spike on 1.5 GB Host)"] --> L1{"Can issue be contained by disabling Public traffic?"}
    L1 -- "Yes (Most Cases)" --> TIER1["Tier 1: Runtime Kill Switch (< 5s)\nSet NETWORK_PUBLIC_ENABLED=false\nAll /api/v1/network/* -> 503\nWorker Paused | MOTO & TAXI Untouched"]
    L1 -- "Single Bad Tenant" --> TIER2["Tier 2: Tenant Quarantine (< 10s)\nUPDATE public_organizations SET is_active=false\nSingle condo/org isolated; others stay live"]
    L1 -- "Severe Bug / Schema Revert Needed" --> TIER3["Tier 3: Full Code + Schema Rollback (< 5 min)\n1. Redeploy previous API image\n2. Backup public_* rows via pg_dump\n3. Run migration:public:revert (M005 -> M001)"]
```

### Tier 1 — Immediate Traffic Kill Switch (`< 5 seconds`, Zero Data Loss)
1. Set Redis key `config:network_public_enabled = 'false'` (or update env `NETWORK_PUBLIC_ENABLED=false` and reload).
2. Effect:
   - `NetworkEnabledGuard` immediately returns `503 NETWORK_DISABLED` for all HTTP/Socket.IO `/api/v1/network/*` traffic.
   - `PublicOfferExpiryWorker` and `PublicScheduledWorker` skip ticks cleanly.
   - Commercial **MOTO** (`FairQueueService`), **TAXI** (`TaxiMatchingService`), `/api/v1/public/track/:token`, and Omise payments continue operating with **0% downtime**.

### Tier 2 — Single-Tenant Quarantine (`< 10 seconds`)
1. Call `PATCH /api/v1/network/platform/organizations/:id` with `{ "isActive": false }` (or run audited SQL via DBA).
2. Effect: Stops new requests, logins, and Socket.IO broadcasts for that specific organization while preserving all data and keeping other partner organizations online.

### Tier 3 — Full Application & Schema Rollback (`< 5 minutes`)
Because `public_*` tables are 100% additive and share zero runtime queries with MOTO/TAXI:
1. Activate **Tier 1** (`NETWORK_PUBLIC_ENABLED=false`).
2. Roll back API & Front-End containers to the pre-Stage 2 tagged Docker image (legacy API safely ignores `public_*` tables).
3. Export pilot data snapshot before schema removal:
   ```bash
   pg_dump "$DATABASE_URL" -t 'public_*' -t 'typeorm_public_migrations' > "backup_public_$(date +%F_%H%M).sql"
   ```
4. Revert migrations strictly in reverse order (`M005` -> `M004` -> `M003` -> `M002` -> `M001`):
   ```bash
   npm run migration:public:revert -w @gozipp/api
   ```
5. Clean ephemeral Redis keys: `SCAN` & `DEL` keys matching `network:*` (zero impact on `win:*` or `driver:*` keys).
6. Run post-rollback verification gate:
   - `npm run test:otp -w @gozipp/api`
   - `npm run test:stages -w @gozipp/api`
   - Verify `GET /api/v1/health` and live `GET /api/v1/passenger/pricing-config`.
