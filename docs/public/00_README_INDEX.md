# GOZIPP Public Architecture R1.0 — Stage 1 Design Index

**Document ID:** `GOZIPP-PUBLIC-R1.0-INDEX`  
**Version:** R1.0 (Stage 1 Design Only — No Source Code Changes)  
**Status:** DESIGN FOR OWNER REVIEW & STAGE 2 ENTRY APPROVAL  
**Date:** 2026-12-02  
**Baseline Verified:** Branch `security/auth-hardening-onboarding-adminapi` (`HEAD 0a299a4` + Stage 0 Security `S1` & Test `R9` verified `95/95` passing across 21 API test files)

---

## 1. Executive Purpose

This specification suite defines the Stage 1 architecture for **GOZIPP Public** — an additive, multi-tenant community and public-benefit mobility module integrated safely into the existing GOZIPP modular monolith (`packages/api`, `apps/web-passenger`, `apps/web-admin`) without altering or degrading existing commercial **MOTO** (`0% GP`) and **TAXI** operations.

All design decisions directly resolve the **Stage 0 Technical Audit Risk Register (`R1`–`R10` + `S1`)** and incorporate the owner's locked Architectural Decision Records (`ADR-001` through `ADR-004`).

---

## 2. Locked Owner Decisions (Architectural Decision Records)

| ADR ID | Decision Topic | Locked R1.0 Rule | Audit Risk Resolved |
|---|---|---|---|
| **ADR-001** | **Provider Identity Isolation** | Public providers (`public_providers`) are completely separate accounts from commercial `drivers` (`MOTO`/`TAXI`). They use separate vehicles (`public_vehicles`) and a separate active-job table (`public_provider_active_assignments`). No shared `driver_id` or `driver_active_assignments`, and zero changes to `FairQueueService` or `win:<id>:queue`. | **R4** (Identity & Lock Conflict) |
| **ADR-002** | **First Pilot Domain & Funding** | Pilot Domain #1 is **Community Shuttle (`COMMUNITY_SHUTTLE`)** for Condominiums, Communities, and Local Administrative Organizations (อปท. / เทศบาล / อบต.). Rides are **100% organization-funded (`0` points / `0` THB to citizens)** and never touch `wallet`, `wallet_transactions`, `trips.credits_used`, or Omise. Schema includes `domain_type` (`COMMUNITY_SHUTTLE`, `ASSISTED_MOBILITY`, `NON_EMERGENCY_MEDICAL`) for future expansion. | **Section 10** (Pilot & Compensation) |
| **ADR-003** | **Emergency Feature Scope** | **Information, GPS Coordinate Card & 1669 Handoff Log ONLY** in R1.0. Shows citizen WGS84 coordinates, nearest landmark/address, and a `tel:1669` one-tap button while logging the event in `public_emergency_handoff_logs` (with optional notification to the tenant safety desk). Strictly NO ambulance dispatch, NO responder ETA/SLA claim, and NO medical record storage until licensed EMS partnership under the Emergency Medical Act B.E. 2551. | **R3** (Safety & Legal Scope) |
| **ADR-004** | **API & Real-Time Namespace** | All Public REST routes sit under `/api/v1/network/*` (`citizen`, `provider`, `org`, `platform`), preserving existing `GET /api/v1/public/track/:token`. All Socket.IO rooms and events use `network:*` (`network:org:<orgId>`, `network:provider:<id>`, `network:request:<id>`, `network:route:<id>`). | **R6** (Namespace Collision) |

---

## 3. Stage 0 Risk Register Resolution Matrix

| Risk ID | Priority | Stage 0 Finding | R1.0 Design Resolution | Spec Reference |
|---|---|---|---|---|
| **R1** | P0 | Boot-time schema changes (`DatabaseMigrationService`) have no rollback path | Public uses strict versioned TypeORM migrations (`typeorm_public_migrations`) with `up()` and reverse `down()` scripts (`M001`–`M005`). Boot DDL service is frozen for Public. | [11_MIGRATION_AND_ROLLBACK.md](./11_MIGRATION_AND_ROLLBACK.md) |
| **R2** | P0 | No tenant isolation in existing Admin console/API | Enforced `organization_id` tenancy with `TenantGuard` (JWT-bound) + PostgreSQL `ROW LEVEL SECURITY` (`FORCE ROW LEVEL SECURITY`). | [07_SECURITY_ARCHITECTURE.md](./07_SECURITY_ARCHITECTURE.md) |
| **R3** | P0 | Emergency claims without licensed EMS responder | Restricted to coordinate card, `tel:1669` handoff, and audit log with mandatory non-dispatch disclaimers in API & UI. | [03_DOMAIN_BOUNDARIES.md](./03_DOMAIN_BOUNDARIES.md) |
| **R4** | P1 | Shared driver identity & cross-domain active-ride lock risk | Separate `public_providers`, `public_vehicles`, and `public_provider_active_assignments` (ADR-001). | [04_DATABASE_DESIGN_ERD.md](./04_DATABASE_DESIGN_ERD.md) |
| **R5** | P1 | In-process `setTimeout` offer expiry drops timers on restart | Durable DB expiry (`expires_at`) + Redis ZSET `network:offers:expiring` polled by multi-replica safe `PublicOfferExpiryWorker`. | [06_DISPATCH_DESIGN.md](./06_DISPATCH_DESIGN.md) |
| **R6** | P1 | `/api/v1/public/track/:token` namespace collision | Dedicated `/api/v1/network/*` REST prefix and `network:*` Socket.IO namespace (ADR-004). | [05_API_CONTRACTS.md](./05_API_CONTRACTS.md) |
| **R7** | P1 | Shared Redis & Postgres capacity on 1.5 GB RAM AWS M-Growth tier | Feature kill-switch (`NETWORK_PUBLIC_ENABLED`), per-tenant caps (`max_active_vehicles`, `max_daily_requests`), isolated throttlers, strict Redis key TTLs. | [02_TARGET_ARCHITECTURE.md](./02_TARGET_ARCHITECTURE.md) |
| **R8** | P2 | Missing integration, front-end, and tenant isolation tests | Stage 2 gates require cross-tenant RLS tests, PostGIS geofence tests, durable expiry worker tests, and existing MOTO regression gate (`95/95`). | [11_MIGRATION_AND_ROLLBACK.md](./11_MIGRATION_AND_ROLLBACK.md) |
| **R9** | P2 | 2 + 8 failing legacy tests and `estimatedFare` spec drift | **RESOLVED prior to R1.0:** `S1` & `R9` fixed and verified (`95/95` passing across 21 API test files). | Verified Baseline |
| **R10** | P2 | Root folder clutter & ~60 legacy reports | Scheduled for an approved hygiene cleanup outside Stage 2 feature branches. | Pre-Stage 2 Hygiene |
| **S1** | High | Unauthenticated driver search leaked driver phone numbers | **RESOLVED prior to R1.0:** `AuthGuard` enforced on `/drivers/search` & `/drivers/candidates`, phone search & payload stripped. | Verified Baseline |

---

## 4. Architecture Document Suite Map

| File | Scope & Contents |
|---|---|
| [00_README_INDEX.md](./00_README_INDEX.md) | Executive index, locked ADRs (`ADR-001`–`004`), Stage 0 risk matrix, and Stage 2 entry gates |
| [02_TARGET_ARCHITECTURE.md](./02_TARGET_ARCHITECTURE.md) | Modular monolith placement, `NetworkModule` structure, front-end entry points, AWS M-Growth resource guardrails |
| [03_DOMAIN_BOUNDARIES.md](./03_DOMAIN_BOUNDARIES.md) | Bounded contexts, Anti-Corruption Layer (ACL), Reuse vs. Do-Not-Reuse contract, Outbox event contracts |
| [04_DATABASE_DESIGN_ERD.md](./04_DATABASE_DESIGN_ERD.md) | Complete Mermaid ERD for 15 new `public_*` tables, column specs, PostGIS indexes, and PostgreSQL RLS policies |
| [05_API_CONTRACTS.md](./05_API_CONTRACTS.md) | `/api/v1/network/*` REST contracts (`citizen`, `provider`, `org`, `platform`), JSON schemas, and `network:*` Socket.IO spec |
| [06_DISPATCH_DESIGN.md](./06_DISPATCH_DESIGN.md) | Mode A Fixed-Route Shuttle & Mode B On-Demand/Scheduled Dispatch, request state machine, durable offer expiry, atomic lock |
| [07_SECURITY_ARCHITECTURE.md](./07_SECURITY_ARCHITECTURE.md) | 4-domain JWT family isolation, 2-layer `TenantGuard` + RLS, PDPA consent/retention governance, 1669 safety guardrails |
| [11_MIGRATION_AND_ROLLBACK.md](./11_MIGRATION_AND_ROLLBACK.md) | Isolated TypeORM migrations (`M001`–`M005`), staging `pg_dump` pre-gate, and 3-tier zero-downtime rollback playbook |

---

## 5. Stage 2 Implementation Entry Gate Checklist

Stage 2 source code implementation **MUST remain blocked** until all four items below are checked off:

- [ ] **Owner Design Sign-Off**: Approval of this R1.0 document suite (`00`, `02`–`07`, `11`).
- [ ] **Live Staging Schema Baseline**: Capture `pg_dump --schema-only --no-owner $DATABASE_URL > docs/public/baseline_staging_schema.sql` to verify `passengers(id)` column definition and PostGIS extension before authoring `M001`.
- [ ] **First Pilot Organization Parameters**: Confirm pilot condo/municipality name, `access_mode` (`OPEN_IN_ZONE` vs. `MEMBERS_ONLY`), operating hours, stop coordinates, and funding model (`FIXED_CONTRACT` vs. `PER_TRIP_SPONSORED`).
- [ ] **PDPA Retention Sign-Off**: Legal/DPO confirmation of the proposed anonymization (`180 days` for `public_service_requests`), safety handoff (`1 year`), and immutable audit log (`3 years`) retention windows.
