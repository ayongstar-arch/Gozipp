# GOZIPP Public Architecture R1.0 — Database Design & ERD

**Document ID:** `GOZIPP-PUBLIC-R1.0-DATABASE-ERD`  
**Version:** R1.0  
**Target Engine:** PostgreSQL 15 + PostGIS 3.4 (`synchronize: false`)  
**Resolves Risks:** `R1` (Versioned Migrations), `R2` (Multi-Tenant Isolation + RLS), `R4` (Isolated Provider & Lock Tables)

---

## 1. Schema Baseline & Cross-Schema Boundary Disclosure

> **Stage 0 Audit Finding:** In the verified baseline, approximately 13 legacy tables exist only in `packages/api/database/database-migration.service.ts` raw SQL (not yet captured in a TypeORM migration directory). Consequently, **Stage 2 Migration `M001` MUST NOT run** until `pg_dump --schema-only --no-owner $DATABASE_URL > docs/public/baseline_staging_schema.sql` confirms the live definition of `passengers(id UUID)` and `postgis` extension availability.

Strict Schema Rules for R1.0:
1. All Public tables use the `public_*` prefix (15 new tables) managed exclusively via versioned TypeORM migrations recorded in `typeorm_public_migrations`.
2. Zero `ALTER TABLE` statements against existing tables (`passengers`, `drivers`, `trips`, `stations`, `wallet`, `admins`, `driver_active_assignments`).
3. Every tenant-owned table includes a non-null `organization_id UUID NOT NULL` column (except `public_emergency_handoff_logs` and `public_audit_logs`, where `organization_id` is nullable for out-of-zone 1669 calls or platform-level staff events) protected by PostgreSQL Row-Level Security (`FORCE ROW LEVEL SECURITY`).

---

## 2. Entity Relationship Diagram (Mermaid)

```mermaid
erDiagram
    passengers ||--o{ public_citizen_memberships : "joins condo or community"
    passengers ||--o{ public_service_requests : "requests shuttle"
    passengers ||--o{ public_emergency_handoff_logs : "triggers 1669 card"
    passengers ||--o{ user_consents : "grants PDPA consent"

    public_organizations ||--o{ public_org_members : "employs staff"
    public_organizations ||--o{ public_citizen_memberships : "verifies members"
    public_organizations ||--o{ public_service_areas : "defines polygons"
    public_organizations ||--o{ public_shuttle_routes : "operates loops"
    public_organizations ||--o{ public_providers : "affiliates drivers"
    public_organizations ||--o{ public_vehicles : "owns or contracts fleet"
    public_organizations ||--o{ public_service_requests : "sponsors 0 THB trips"
    public_organizations ||--o{ public_audit_logs : "scopes audit trail"

    public_service_areas ||--o{ public_shuttle_routes : "contains routes"
    public_service_areas ||--o{ public_service_requests : "bounds requests"

    public_shuttle_routes ||--o{ public_shuttle_stops : "orders stops"
    public_shuttle_routes ||--o{ public_provider_shifts : "assigned to loop"
    public_shuttle_routes ||--o{ public_service_requests : "referenced by STOP_PICKUP"

    public_providers ||--o{ public_vehicles : "assigned vehicle"
    public_providers ||--o{ public_provider_shifts : "clocks shift"
    public_providers ||--o{ public_dispatch_offers : "receives offer"
    public_providers ||--o| public_provider_active_assignments : "max 1 active job"

    public_vehicles ||--o{ public_vehicle_documents : "stores DLT and insurance"
    public_vehicles ||--o{ public_provider_shifts : "driven in shift"

    public_service_requests ||--o{ public_dispatch_offers : "tracks progressive offers"
    public_service_requests ||--o| public_provider_active_assignments : "locked to 1 provider"

    public_organizations {
        uuid id PK
        varchar slug UK "unique URL slug"
        varchar name_th
        varchar name_en
        varchar org_type "MUNICIPALITY | CONDO | COMMUNITY | HOSPITAL_PARTNER"
        varchar funding_model "FIXED_CONTRACT | PER_TRIP_SPONSORED | PER_HOUR_SPONSORED"
        varchar access_mode "OPEN_IN_ZONE | MEMBERS_ONLY"
        int max_active_vehicles
        int max_daily_requests
        boolean is_active
        timestamptz contract_end_at
    }

    public_org_members {
        uuid id PK
        uuid organization_id FK
        varchar username UK
        varchar org_role "ORG_ADMIN | ORG_DISPATCHER | ORG_VIEWER"
        text password_hash
        text totp_secret_enc
        boolean mfa_enabled
        boolean is_active
    }

    public_citizen_memberships {
        uuid id PK
        uuid organization_id FK
        uuid passenger_id FK
        varchar member_code
        varchar unit_or_household
        varchar verification_status "PENDING | APPROVED | REVOKED"
        uuid approved_by
    }

    public_service_areas {
        uuid id PK
        uuid organization_id FK
        varchar name_th
        varchar domain_type "COMMUNITY_SHUTTLE | ASSISTED_MOBILITY | NON_EMERGENCY_MEDICAL"
        geography_poly boundary "PostGIS GEOGRAPHY(Polygon, 4326)"
        jsonb operating_hours
        boolean allow_on_demand
        boolean allow_scheduled
        boolean is_active
    }

    public_shuttle_routes {
        uuid id PK
        uuid organization_id FK
        uuid service_area_id FK
        varchar code
        varchar name_th
        varchar route_mode "FIXED_LOOP | POINT_TO_POINT | FLEX_ZONE"
        jsonb polyline_geojson
        jsonb schedule_json
        int headway_mins
        boolean is_active
    }

    public_shuttle_stops {
        uuid id PK
        uuid organization_id FK
        uuid route_id FK
        int stop_sequence
        varchar name_th
        geography_point location "PostGIS GEOGRAPHY(Point, 4326)"
        int geofence_radius_m
        boolean is_accessible
    }

    public_providers {
        uuid id PK
        uuid organization_id FK
        varchar phone UK
        text pin_hash
        varchar full_name
        varchar license_no
        date license_expiry_date
        varchar verification_status "PENDING | APPROVED | SUSPENDED | REVOKED"
        varchar current_status "OFFLINE | IDLE | ON_ROUTE_RUN | BUSY"
        geography_point last_location "PostGIS GEOGRAPHY(Point, 4326)"
        timestamptz last_seen_at
    }

    public_vehicles {
        uuid id PK
        uuid organization_id FK
        uuid assigned_provider_id FK "nullable"
        varchar plate
        varchar vehicle_type "EV_GOLF_SHUTTLE | VAN | MINIBUS | SEDAN | WHEELCHAIR_VAN"
        int seat_capacity
        int wheelchair_slots
        varchar verification_status "PENDING | VERIFIED | SUSPENDED"
        date insurance_expiry_date
        boolean is_active
    }

    public_vehicle_documents {
        uuid id PK
        uuid organization_id FK
        uuid vehicle_id FK
        varchar doc_type
        text file_url
        date expiry_date
        varchar status "PENDING | VERIFIED | REJECTED"
    }

    public_provider_shifts {
        uuid id PK
        uuid organization_id FK
        uuid provider_id FK
        uuid vehicle_id FK
        uuid route_id FK "nullable for ON_DEMAND_POOL"
        varchar shift_mode "FIXED_ROUTE_RUN | ON_DEMAND_POOL"
        timestamptz started_at
        timestamptz ended_at
        int stops_visited_count
        int boardings_count
    }

    public_service_requests {
        uuid id PK
        uuid organization_id FK
        uuid service_area_id FK
        uuid passenger_id FK
        varchar domain_type "COMMUNITY_SHUTTLE"
        varchar booking_mode "ON_DEMAND | SCHEDULED | STOP_PICKUP"
        uuid route_id FK "nullable"
        uuid pickup_stop_id FK "nullable"
        uuid dropoff_stop_id FK "nullable"
        geography_point pickup_location "PostGIS GEOGRAPHY(Point, 4326)"
        geography_point dropoff_location "PostGIS GEOGRAPHY(Point, 4326)"
        int passenger_count
        boolean mobility_aid_needed
        timestamptz scheduled_for
        varchar status "SCHEDULED | DISPATCHING | ASSIGNED | ARRIVED_PICKUP | ON_BOARD | COMPLETED | CANCELLED"
        uuid assigned_provider_id FK "nullable"
        uuid assigned_vehicle_id FK "nullable"
        varchar idempotency_key "unique per passenger_id"
        boolean arrival_verified
    }

    public_dispatch_offers {
        uuid id PK
        uuid organization_id FK
        uuid request_id FK
        uuid provider_id FK
        uuid vehicle_id FK
        int round_no
        float distance_m
        numeric score
        varchar state "OFFERED | ACCEPTED | REJECTED | EXPIRED | SUPERSEDED"
        timestamptz expires_at "durable timeout column"
    }

    public_provider_active_assignments {
        uuid id PK
        uuid organization_id FK
        uuid provider_id UK "global 1 active job per Public provider"
        uuid request_id UK "max 1 active assignment per request"
        uuid vehicle_id FK
        varchar state
        timestamptz assigned_at
    }

    public_emergency_handoff_logs {
        uuid id PK
        uuid organization_id FK "nullable when triggered outside active org zone"
        uuid passenger_id FK
        geography_point caller_location "PostGIS GEOGRAPHY(Point, 4326)"
        float accuracy_m
        text resolved_address
        varchar handoff_target "EMS_1669 | LOCAL_MUNICIPAL_DESK"
        boolean org_alerted
        timestamptz created_at
    }

    public_audit_logs {
        uuid id PK
        uuid organization_id FK "nullable for platform-level events"
        varchar actor_id
        varchar actor_type "ORG_STAFF | PLATFORM_ADMIN | PROVIDER | SYSTEM"
        varchar actor_role
        varchar action
        varchar resource_type
        varchar resource_id
        jsonb metadata
        timestamptz created_at
    }
```

---

## 3. Data Dictionary & Table Specifications (15 New Tables)

| # | Table | Key Columns & Constraints | Purpose |
|---|---|---|---|
| 1 | `public_organizations` | `id UUID PK`, `slug VARCHAR(80) UNIQUE`, `org_type`, `funding_model`, `access_mode`, `max_active_vehicles INT CHECK (> 0)`, `max_daily_requests INT CHECK (> 0)`, `is_active BOOLEAN` | Tenant master record for condos, municipalities, communities, or future hospital partners |
| 2 | `public_org_members` | `id UUID PK`, `organization_id UUID FK`, `username VARCHAR(100) UNIQUE`, `password_hash`, `totp_secret_enc`, `mfa_enabled`, `org_role` (`ORG_ADMIN`, `ORG_DISPATCHER`, `ORG_VIEWER`), `locked_until` | Organization console operators (MFA mandatory, separate from platform `admins`) |
| 3 | `public_citizen_memberships` | `id UUID PK`, `organization_id UUID FK`, `passenger_id UUID FK -> passengers(id)`, `member_code`, `unit_or_household`, `verification_status`, `UNIQUE(organization_id, passenger_id)` | Controls resident/member eligibility when `access_mode = 'MEMBERS_ONLY'` (e.g., private condos) |
| 4 | `public_service_areas` | `id UUID PK`, `organization_id UUID FK`, `domain_type`, `boundary GEOGRAPHY(Polygon, 4326)`, `operating_hours JSONB`, `allow_on_demand`, `allow_scheduled` | Geo-fenced operational polygon (`ST_Covers`) & service schedule window |
| 5 | `public_shuttle_routes` | `id UUID PK`, `organization_id UUID FK`, `service_area_id UUID FK`, `code`, `route_mode` (`FIXED_LOOP`, `POINT_TO_POINT`, `FLEX_ZONE`), `polyline_geojson JSONB`, `schedule_json JSONB`, `headway_mins` | Community shuttle loop routes & timetables |
| 6 | `public_shuttle_stops` | `id UUID PK`, `organization_id UUID FK`, `route_id UUID FK`, `stop_sequence INT`, `location GEOGRAPHY(Point, 4326)`, `geofence_radius_m INT DEFAULT 60`, `is_accessible`, `UNIQUE(route_id, stop_sequence)` | Ordered boarding/alighting stops along fixed routes |
| 7 | `public_providers` | `id UUID PK`, `organization_id UUID FK`, `phone VARCHAR(20) UNIQUE`, `pin_hash`, `license_no`, `license_expiry_date`, `verification_status`, `current_status`, `last_location GEOGRAPHY(Point, 4326)` | Isolated organization drivers/volunteers (`ADR-001` — zero links to `drivers` table) |
| 8 | `public_vehicles` | `id UUID PK`, `organization_id UUID FK`, `assigned_provider_id UUID FK NULL`, `plate`, `vehicle_type`, `seat_capacity`, `wheelchair_slots`, `verification_status`, `insurance_expiry_date`, `UNIQUE(organization_id, plate)` | Community shuttle fleet (`EV_GOLF_SHUTTLE`, `VAN`, `MINIBUS`, `SEDAN`, `WHEELCHAIR_VAN`) |
| 9 | `public_vehicle_documents` | `id UUID PK`, `organization_id UUID FK`, `vehicle_id UUID FK`, `doc_type`, `file_url`, `expiry_date`, `status`, `reviewed_by`, `reviewed_at` | Insurance, registration, and annual safety inspection records |
| 10 | `public_provider_shifts` | `id UUID PK`, `organization_id UUID FK`, `provider_id UUID FK`, `vehicle_id UUID FK`, `route_id UUID FK NULL`, `shift_mode` (`FIXED_ROUTE_RUN`, `ON_DEMAND_POOL`), `started_at`, `ended_at`, `stops_visited_count`, `boardings_count` | Work shift & fixed-route headcount telemetry for sponsor utilization reports |
| 11 | `public_service_requests` | `id UUID PK`, `organization_id UUID FK`, `service_area_id UUID FK`, `passenger_id UUID FK`, `booking_mode`, `pickup_location GEOGRAPHY(Point, 4326)`, `dropoff_location GEOGRAPHY(Point, 4326)`, `passenger_count`, `mobility_aid_needed`, `scheduled_for`, `status`, `idempotency_key`, `UNIQUE(passenger_id, idempotency_key)` | Sponsored shuttle requests (zero monetary points/fare columns; `0` THB to citizen) |
| 12 | `public_dispatch_offers` | `id UUID PK`, `organization_id UUID FK`, `request_id UUID FK`, `provider_id UUID FK`, `vehicle_id UUID FK`, `round_no`, `distance_m`, `score`, `state`, `offered_at`, `expires_at`, `responded_at` | Durable offer ledger eliminating in-process `setTimeout` data loss (`R5`) |
| 13 | `public_provider_active_assignments` | `id UUID PK`, `organization_id UUID FK`, `provider_id UUID UNIQUE`, `request_id UUID UNIQUE`, `vehicle_id UUID`, `state`, `assigned_at` | Atomic concurrency lock guaranteeing 1 active on-demand job per Public provider |
| 14 | `public_emergency_handoff_logs` | `id UUID PK`, `organization_id UUID FK NULL`, `passenger_id UUID FK`, `caller_location GEOGRAPHY(Point, 4326)`, `accuracy_m`, `resolved_address`, `handoff_target`, `org_alerted`, `created_at` | Audit record of 1669 info-card activations (no patient clinical data stored) |
| 15 | `public_audit_logs` | `id UUID PK`, `organization_id UUID FK NULL`, `actor_id`, `actor_type`, `actor_role`, `action`, `resource_type`, `resource_id`, `metadata JSONB`, `ip_address`, `created_at` | Append-only governance log scoped by `organization_id` |

---

## 4. Index Strategy

| Table | Index Name | Definition | Query Pattern Served |
|---|---|---|---|
| `public_service_areas` | `idx_pub_areas_boundary` | `USING GIST (boundary)` | Citizen nearby shuttle lookup (`ST_Covers(boundary, ST_MakePoint(lng, lat)::geography)`) |
| `public_service_areas` | `idx_pub_areas_org_active` | `(organization_id, is_active)` | Tenant route/zone validation |
| `public_shuttle_stops` | `idx_pub_stops_location` | `USING GIST (location)` | Nearest stop & `60m` provider arrival geofence check |
| `public_providers` | `idx_pub_providers_org_status` | `(organization_id, verification_status, current_status)` | On-demand candidate pool query |
| `public_providers` | `idx_pub_providers_loc` | `USING GIST (last_location)` | Spatial distance sorting within org polygon |
| `public_provider_shifts` | `idx_pub_shifts_open` | `(organization_id, provider_id) WHERE ended_at IS NULL` | Enforce single open shift per provider |
| `public_service_requests` | `idx_pub_req_org_status` | `(organization_id, status, requested_at DESC)` | Org live dispatch board & SLA metrics |
| `public_service_requests` | `idx_pub_req_scheduled` | `(status, scheduled_for) WHERE status = 'SCHEDULED'` | 15-minute pre-dispatch scheduler worker |
| `public_dispatch_offers` | `idx_pub_offers_expiring` | `(expires_at) WHERE state = 'OFFERED'` | 2s `PublicOfferExpiryWorker` atomic expiry sweep |
| `public_audit_logs` | `idx_pub_audit_org_created` | `(organization_id, created_at DESC)` | Tenant portal audit log pagination |

---

## 5. PostgreSQL Row-Level Security (RLS) Policy Design (`R2`)

Stage 2 Migration `M005` enables and forces RLS on every tenant-scoped `public_*` table. Platform admin workers and cross-org discovery endpoints explicitly assume either `app.bypass_rls = 'on'` (restricted to `NetworkCitizenDiscovery` / `PlatformAdminService` methods audited in code review) or set `app.current_org_id` inside each transaction via `TenantRlsInterceptor`:

```sql
-- Example enforced on all tenant-owned public_* tables (M005)
ALTER TABLE public_service_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public_service_requests FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_public_service_requests
  ON public_service_requests
  USING (
    current_setting('app.bypass_rls', true) = 'on'
    OR organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.bypass_rls', true) = 'on'
    OR organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
  );
```

This guarantees that even if a future SQL query omits a `WHERE organization_id = $1` clause, PostgreSQL itself returns `0` rows across tenants rather than leaking another condo or municipality's residents or trips.
