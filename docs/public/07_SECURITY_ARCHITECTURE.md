# GOZIPP Public Architecture R1.0 — Security, Privacy & Multi-Tenant Architecture

**Document ID:** `GOZIPP-PUBLIC-R1.0-SECURITY-ARCH`  
**Version:** R1.0  
**Resolves Risks:** `R2` (No Tenant Isolation), `R3` (Emergency Legal/Safety Guardrails), `S1` (PII Exposure Baseline Hardening)

---

## 1. Threat Model & Trust Boundaries

| Threat Vector | Stage 0 Baseline Status | R1.0 Mitigation Control |
|---|---|---|
| **Cross-Tenant Data Access (`R2`)** | Existing `AdminGuard` is global across all stations & regions | Mandatory `jwt.orgId` binding in `TenantGuard` + PostgreSQL `FORCE ROW LEVEL SECURITY` (`app.current_org_id`) |
| **Token Privilege / Domain Confusion (`R4`)** | All users shared `AuthGuard` without explicit `tokenFamily` gate on every consumer | Explicit `tokenFamily` enforcement (`PASSENGER`, `NETWORK_PROVIDER`, `NETWORK_ORG_STAFF`, `ADMIN`); commercial `DRIVER` tokens explicitly denied (`403`) on all `/api/v1/network/*` routes |
| **IDOR via Body `organizationId`** | Clients could pass target IDs in bodies unless stripped | Global `ValidationPipe` (`forbidNonWhitelisted: true`) rejects unexpected `organizationId`; service layer reads `req.tenant.organizationId` strictly from signed JWT |
| **Unauthenticated Driver/Provider Enumeration (`S1`)** | Fixed in Stage 0 baseline for commercial `/drivers/search` | No unauthenticated endpoints exist under `/api/v1/network/*`; citizen & viewer responses strip provider phone numbers (`tel:` masking / in-app chat) |
| **Unsafe Emergency Medical Claims (`R3`)** | Existing SOS does not partner with licensed EMS | Explicit non-dispatch disclaimers in API + UI; no clinical diagnosis stored; prominent `tel:1669` handoff button |

---

## 2. Four-Domain Authentication & Guard Stack

```mermaid
flowchart TD
    REQ["Incoming Request to /api/v1/network/*"] --> KILL{"NETWORK_PUBLIC_ENABLED == true?"}
    KILL -- "false" --> R503["503 Service Disabled"]
    KILL -- "true" --> FAMILY{"JWT Signature & tokenFamily Check"}

    FAMILY -- "DRIVER (Commercial MOTO/TAXI)" --> R403_DRV["403 Forbidden (ADR-001 Strict Separation)"]
    FAMILY -- "PASSENGER" --> CITIZEN_PATH["Citizen Routes (/citizen/*)\nAuthGuard + ConsentCheck + Org AccessMode Check"]
    FAMILY -- "NETWORK_PROVIDER" --> PROV_PATH["Provider Routes (/provider/*)\nTenantGuard (jwt.orgId) + TenantRlsInterceptor"]
    FAMILY -- "NETWORK_ORG_STAFF (mfa: true)" --> ORG_PATH["Organization Portal (/org/*)\nTenantGuard + TenantRlsInterceptor + OrgRolesGuard"]
    FAMILY -- "ADMIN (SUPER_ADMIN only)" --> PLAT_PATH["Platform Admin (/platform/*)\nTenant Provisioning & Kill-Switch ONLY"]
```

### JWT Claim Contracts
- **`PASSENGER`** (existing secret `JWT_SECRET`, `1h` access + rotated refresh):
  `{ sub: passengerId, role: 'PASSENGER', tokenFamily: 'PASSENGER' }`
- **`NETWORK_PROVIDER`** (`1h` access + rotated refresh with device binding):
  `{ sub: providerId, role: 'PUBLIC_PROVIDER', orgId: organizationId, tokenFamily: 'NETWORK_PROVIDER' }`
- **`NETWORK_ORG_STAFF`** (`1h` HttpOnly cookie, mandatory TOTP MFA on every new login):
  `{ sub: memberId, role: 'ORG_ADMIN' | 'ORG_DISPATCHER' | 'ORG_VIEWER', orgId: organizationId, mfa: true, tokenFamily: 'NETWORK_ORG_STAFF' }`
- **Session Revocation**: Reuses Redis token blacklist (`revoked:jti:<jti>`) + hashed refresh tokens so revoking a condo juristic staff member or shuttle driver terminates active sessions immediately.

---

## 3. Defense-in-Depth Two-Layer Tenant Isolation (`R2`)

Relying solely on TypeORM `where: { organization_id }` filters is error-prone when future developers write raw PostGIS queries (`DataSource.query(...)`). R1.0 enforces tenancy in **two independent layers**:

1. **Application Layer (`TenantGuard`)**:
   - Runs on every `/api/v1/network/provider/*` and `/api/v1/network/org/*` route.
   - Extracts `orgId` solely from verified JWT claims and rejects missing/inactive organizations (`public_organizations.is_active = false` -> `403 TENANT_SUSPENDED`).
   - Attaches frozen `req.tenant = Object.freeze({ organizationId })`.
2. **PostgreSQL Engine Layer (`TenantRlsInterceptor` + RLS)**:
   - Wraps controller database access inside a scoped transaction / `QueryRunner`:
     ```sql
     SELECT set_config('app.current_org_id', $1, true);
     ```
   - `FORCE ROW LEVEL SECURITY` on all tenant tables (`public_org_members`, `public_citizen_memberships`, `public_service_areas`, `public_shuttle_routes`, `public_shuttle_stops`, `public_providers`, `public_vehicles`, `public_vehicle_documents`, `public_provider_shifts`, `public_service_requests`, `public_dispatch_offers`, `public_provider_active_assignments`, `public_audit_logs`) prevents cross-tenant `SELECT`/`INSERT`/`UPDATE`/`DELETE` even against the API's primary DB role.
   - Cross-org Citizen Discovery (`GET /citizen/organizations/nearby`) runs via a narrowly scoped helper calling `set_config('app.bypass_rls', 'on', true)` only on `public_organizations`, `public_service_areas`, and `public_shuttle_routes` — returning ONLY public organization metadata and route polygons, never citizen/member/trip records.

---

## 4. PDPA Compliance, Data Minimization & Retention Governance

### 4.1 Explicit Consent Ledger (`user_consents` Extensions)
New `consent_type` constants recorded atomically during Citizen activation of Public features:
- `NETWORK_SHUTTLE_TERMS` (`REQUIRED`): Governs sponsored shuttle booking and live GPS pickup pin submission.
- `NETWORK_ORG_MEMBERSHIP_SHARE` (`REQUIRED only when organization access_mode = 'MEMBERS_ONLY'`): Explicit approval to share citizen's name, unit/member code, and verification status with the target condo/community juristic office.
- `NETWORK_ACCESSIBILITY_PREF` (`OPTIONAL`): Explicit opt-in for saving `mobility_aid_needed` preference (`BOOLEAN` only — **zero medical history, conditions, or ID numbers collected in R1.0**).

### 4.2 PII Minimization Matrix

| Data Field | Citizen Screen | Provider App | `ORG_DISPATCHER` | `ORG_VIEWER` |
|---|---|---|---|---|
| **Provider Phone Number** | **Hidden** (calls route via org hotline if enabled) | Own profile only | Visible for shift ops | **Masked** (`081-XXX-1234`) |
| **Citizen Phone Number** | Own profile | **Hidden** (masked or in-app status only) | Visible during active request | **Masked** (`089-XXX-5678`) |
| **Citizen Home Unit (`MEMBERS_ONLY`)** | Own membership | Pickup address label only | Full unit code | Aggregated / masked |
| **Real-Time GPS History** | Ephemeral Redis (`300s` TTL) | Ephemeral Redis (`300s` TTL) | Live map only | No raw breadcrumbs |

### 4.3 Proposed Retention & Anonymization Schedule *(Pending Stage 2 PDPA DPO Sign-Off)*

| Table / Keyspace | Raw Retention | Automated Post-Window Action | Legal / Operational Basis |
|---|---|---|---|
| Redis `network:*:geo` breadcrumbs | `300 seconds` (5 min) | Auto-expired by Redis `EX 300` | Operational real-time tracking only |
| `public_service_requests` exact GPS (`pickup_location`, `dropoff_location`, `pickup_address`) | `180 days` | Scheduled purge snaps coordinates to `ST_SnapToGrid(..., 0.005)` (~500m) and redacts street/unit strings while keeping aggregate zone counts | Sponsor ridership reporting without permanent movement profiling |
| `public_emergency_handoff_logs` | `365 days` | Hard delete after 1 year unless flagged by legal hold | Safety & 1669 coordinate handoff accountability |
| `public_audit_logs` | `1,095 days` (3 years) | Immutable append-only storage | Municipal / condo audit compliance |

---

## 5. Emergency 1669 Legal & Safety Guardrails (`R3`)

To prevent any user from assuming GOZIPP Public dispatches an ambulance in R1.0:
1. Every response from `POST /api/v1/network/citizen/emergency/1669-handoff` includes mandatory fields `disclaimerTh` and `disclaimerEn`.
2. The UI button must read **"ดูพิกัด & โทรฉุกเฉิน 1669"** (never "เรียกรถพยาบาล").
3. The handoff screen immediately opens an oversized `tel:1669` button alongside the citizen's formatted latitude/longitude and Thai address so the caller can state their location clearly to the official 1669 operator.
4. Tenant notification (`NETWORK_EMERGENCY_DESK_ALERT`) is strictly advisory ("ลูกบ้านเปิดหน้าจอแจ้งพิกัด 1669 บริเวณ ...") so condo juristic security guards can clear a gate barrier if an ambulance arrives — never imposing an SLA on GOZIPP or the shuttle driver.
