# GOZIPP Public Architecture R1.0 — Target Architecture

**Document ID:** `GOZIPP-PUBLIC-R1.0-TARGET-ARCH`  
**Version:** R1.0  
**Resolves Risks:** `R2` (Tenant Isolation), `R4` (Provider Separation), `R6` (Namespace Separation), `R7` (1.5 GB Capacity Guardrails)

---

## 1. Architectural Strategy: Additive Modular Monolith

GOZIPP already runs as a TypeScript/NestJS modular monolith backed by PostgreSQL 15 + PostGIS 3.4, Redis 7, and Socket.IO 4.8. Rather than provisioning separate microservices (which would exceed the ~1.5 GB RAM budget on the AWS M-Growth deployment profile and duplicate TLS/auth/proxy overhead), GOZIPP Public is designed as a strictly decoupled NestJS feature module — `NetworkModule` — living under `packages/api/network/`.

Core structural guarantees:
1. **Zero Regression to MOTO/TAXI**: Commercial controllers (`PassengerController`, `DriverController`, `AdminController`), `FairQueueService`, `TaxiMatchingService`, `CreditService`, and `trips`/`drivers`/`wallet` remain completely untouched.
2. **Hard Namespace Isolation**: All REST routes sit under `/api/v1/network/*`, keeping `/api/v1/public/track/:token` (`PublicTrackController`) intact (`ADR-004`).
3. **Separate Provider Identity & Fleet**: `public_providers`, `public_vehicles`, and `public_provider_active_assignments` share zero foreign keys or runtime locks with commercial `drivers` (`ADR-001`).
4. **Citizen Frictionless Reuse**: Citizens authenticate with existing `PASSENGER` JWTs (`passengers` table) and access Community Shuttle features via a feature-flagged `/network` route inside `apps/web-passenger`.

---

## 2. System Component Architecture

```mermaid
flowchart TD
    subgraph ClientApps["Client Applications (Bilingual TH / EN)"]
        CITIZEN_UI["Passenger PWA (/network)\nCitizen Shuttle & 1669 Info"]
        PROVIDER_UI["Public Provider PWA (/provider)\nShift, Loop Tracking & Offers"]
        ORG_UI["Organization Portal (/org)\nCondo / Municipality Ops & SLA"]
        PLAT_UI["Platform Admin Console\nTenant Provisioning (SUPER_ADMIN)"]
    end

    subgraph EdgeProxy["Next.js Rewrites & NestJS API Edge (/api/v1/network/*)"]
        KILL_SWITCH["NetworkEnabledGuard\n(NETWORK_PUBLIC_ENABLED)"]
        RATE_LIMIT["Named Network Throttlers\n(Citizen 30/m, GPS 20/m, Org 60/m)"]
        AUTH_FAMILY["JWT Family Guards\nPASSENGER | NETWORK_PROVIDER | NETWORK_ORG_STAFF | ADMIN"]
        TENANT_GUARD["TenantGuard + TenantRlsInterceptor\n(app.current_org_id)"]
    end

    subgraph NetworkModule["packages/api/network (Isolated NestJS Feature Module)"]
        CTRL_REST["Network Controllers\ncitizen | provider | org | platform"]
        SVC_ORCH["NetworkServices\nOrg, Route, Membership, 1669 Handoff"]
        SVC_DISP["PublicDispatchService\nZone/Capacity Filter & Ranking"]
        WORKER_EXP["PublicOfferExpiryWorker\n2s Multi-Replica DB + ZSET Poller"]
        GW_NET["Socket.IO Namespace / Rooms\n(network:*) via Redis Adapter"]
    end

    subgraph SharedKernel["Shared Platform Kernel (Controlled ACL Interfaces)"]
        OUTBOX["OutboxService\n(outbox_events table)"]
        PUSH["PushService (FCM)"]
        CONSENT["Consent Ledger (user_consents)"]
    end

    subgraph DataStores["Data Tier (Shared Infra, Isolated Tables & Keyspaces)"]
        PG_PUBLIC[("PostgreSQL 15 + PostGIS\n15 public_* tables + RLS\n(typeorm_public_migrations)")]
        REDIS_NET[("Redis 7\nKeys strictly prefixed network:*\nMandatory EX TTL <= 86400s")]
        PG_LEGACY[("Commercial Tables FROZEN\ndrivers, trips, wallet, stations")]
    end

    CITIZEN_UI --> KILL_SWITCH
    PROVIDER_UI --> KILL_SWITCH
    ORG_UI --> KILL_SWITCH
    PLAT_UI --> KILL_SWITCH

    KILL_SWITCH --> RATE_LIMIT --> AUTH_FAMILY --> TENANT_GUARD --> CTRL_REST
    CTRL_REST --> SVC_ORCH
    CTRL_REST --> SVC_DISP
    SVC_DISP --> OUTBOX
    OUTBOX -.-> GW_NET
    SVC_DISP --> PUSH
    SVC_ORCH --> CONSENT
    WORKER_EXP --> PG_PUBLIC
    WORKER_EXP --> REDIS_NET
    SVC_ORCH --> PG_PUBLIC
    SVC_DISP --> PG_PUBLIC
    SVC_DISP --> REDIS_NET
    GW_NET --> REDIS_NET
```

---

## 3. Front-End Topology (R1.0 Community Shuttle Pilot)

| Surface | Host Application | Route / Entry Point | Auth Token Family | Role in R1.0 Pilot |
|---|---|---|---|---|
| **Citizen Shuttle & 1669** | `apps/web-passenger` | `/network` (+ deep link `/network?org=<slug>`) | `PASSENGER` (existing OTP/PIN) | Discover nearby shuttles, view live shuttle loop map & stop ETAs, join condo/community roster, request on-demand/scheduled feeder rides (0 THB/0 pts), view 1669 GPS card |
| **Provider Companion** | `apps/web-passenger` or isolated build route `/provider` (NOT `mobile-driver`) | `/provider` | `NETWORK_PROVIDER` | Login with org-issued provider phone + PIN, start vehicle shift (`FIXED_ROUTE_RUN` or `ON_DEMAND_POOL`), stream GPS, tally fixed-route boardings, accept/reject offers |
| **Organization Portal** | `apps/web-admin` | `/org` | `NETWORK_ORG_STAFF` (TOTP MFA mandatory) | Manage condo/municipal service polygons, shuttle stops/routes, approve resident memberships, verify org vehicles, manual dispatch override, export funding utilization CSV |
| **Platform Tenant Ops** | `apps/web-admin` | Existing console tab (`SUPER_ADMIN`) | `ADMIN` (`SUPER_ADMIN` only) | Create partner organizations, assign `max_active_vehicles`/`max_daily_requests` quotas, toggle `NETWORK_PUBLIC_ENABLED` |

> **Isolation Rationale for Provider UI:** Putting `NETWORK_PROVIDER` flows inside `apps/mobile-driver` would risk mixing MOTO Fair Queue WebSocket listeners, cash-fare job offer cards, and Station UI state with unpaid municipal shuttle shifts. Keeping `/provider` as a separate lightweight route tree guarantees `DriverApp.tsx` remains untouched.

---

## 4. Infrastructure & 1.5 GB RAM AWS M-Growth Guardrails (Resolves `R7`)

```mermaid
flowchart LR
    TRAFFIC["Incoming HTTP & WS Traffic"] --> NGINX["Nginx Edge Reverse Proxy"]
    NGINX --> API_PROC["NestJS API Process\n(max-old-space-size=768MB)"]
    API_PROC --> MOTO_LANE["Commercial Lane\n/api/v1/passenger, /driver, /admin\n(Default Throttler: 100/min)"]
    API_PROC --> NET_LANE["Public Network Lane\n/api/v1/network/*\n(Kill-Switch + Strict Quotas)"]
    NET_LANE --> PG_POOL["Shared TypeORM PG Pool\nTenant Queries Bounded <= 5s stmt_timeout"]
    NET_LANE --> REDIS_CAP["Redis 7 Key Budget\nnetwork:* keys ONLY\nMandatory EX TTL (300s - 86400s)"]
```

Operational protections built into the target architecture:
1. **Runtime Kill Switch (`NETWORK_PUBLIC_ENABLED`)**: Evaluated first in `NetworkEnabledGuard` and `PublicOfferExpiryWorker`. Flipping the environment/Redis flag disables all Public endpoints (`HTTP 503`) and pauses background polling in `< 5 seconds` without restarting the container or interrupting MOTO/TAXI rides.
2. **Quota Ceiling per Organization**: Every organization carries `max_active_vehicles` (e.g., `5` for a condo shuttle, `15` for a municipality) and `max_daily_requests` enforced in application logic before dispatch starts, bounding DB/Redis fan-out on single-node 1.5 GB hosts.
3. **Bounded Polling & Statement Timeouts**: `PublicOfferExpiryWorker` polls Redis `ZRANGEBYSCORE network:offers:expiring -inf <now> LIMIT 0 25` first (an O(log N) in-memory read costing virtually zero DB CPU when idle) and only executes PostgreSQL `UPDATE ... WHERE id = ANY($1)` when expired offers actually exist.
4. **Separate TypeORM Connection Options for Schema Migrations**: Runtime queries share the existing NestJS `DataSource`; schema DDL runs exclusively offline/CI via `public-migration.datasource.ts` (`synchronize: false`).

---

## 5. Scalability Path Beyond Pilot

Because all dispatch state (offers, expiry timestamps, active assignments) lives in PostgreSQL + Redis rather than in-process `setTimeout` timers or local `Map` state, the module supports horizontal scaling (`2+` API containers behind Nginx + `@socket.io/redis-adapter`) without code changes when migrating off the single-node AWS M-Growth tier.
