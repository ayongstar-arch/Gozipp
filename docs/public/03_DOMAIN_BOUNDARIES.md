# GOZIPP Public Architecture R1.0 — Domain Boundaries & Anti-Corruption Layer

**Document ID:** `GOZIPP-PUBLIC-R1.0-DOMAIN-BOUNDARIES`  
**Version:** R1.0  
**Resolves Risks:** `R3` (Emergency Scope), `R4` (Shared Driver Identity), `R6` (Namespace Separation)

---

## 1. Bounded Context Map

GOZIPP separates into four distinct bounded contexts connected exclusively through explicit Anti-Corruption Layer (ACL) interfaces in the Shared Platform Kernel. No Public module is allowed to import commercial domain services directly (`DriverService`, `PassengerService`, `FairQueueService`, `TaxiMatchingService`, `CreditService`).

```mermaid
flowchart TD
    subgraph CommercialContext["1. Commercial Mobility Context (FROZEN)"]
        MOTO["MOTO Win Fair Queue\n(FairQueueService, stations)"]
        TAXI["TAXI Progressive Matching\n(TaxiMatchingService)"]
        WALLET["Points Wallet & Omise\n(CreditService, wallet, ledger)"]
        COMM_DRIVERS["Commercial Drivers\n(drivers, driver_active_assignments, trips)"]
    end

    subgraph SharedKernel["2. Shared Platform Kernel (ACL Interfaces)"]
        ID_PASS["Citizen Identity\n(passengers table & AuthGuard PASSENGER JWT)"]
        PDPA["Consent Ledger Interface\n(ConsentService -> user_consents)"]
        OUTBOX_IF["Transactional Outbox\n(OutboxService -> outbox_events)"]
        NOTIFY_IF["Messaging Gateways\n(PushService FCM, SmsService)"]
    end

    subgraph PublicNetworkContext["3. GOZIPP Public Network Context (NEW)"]
        TENANCY["Organization & Tenancy\n(public_organizations, public_org_members, memberships)"]
        FLEET["Org Fleet & Providers\n(public_providers, public_vehicles, shifts)"]
        SHUTTLE["Community Shuttle Dispatch\n(routes, stops, requests, offers, active lock)"]
        REPORT["Funding & SLA Reporting\n(ridership, boardings, cost-per-trip)"]
    end

    subgraph EmergencyContext["4. Emergency 1669 Info & Handoff Context (NEW - R3)"]
        LOC_RES["Coordinate & Landmark Formatter\n(WGS84 + PostGIS/Nominatim read-only)"]
        HANDOFF["1669 Tel Handoff & Audit Logger\n(public_emergency_handoff_logs)"]
    end

    PublicNetworkContext -->|Reuses citizen session| ID_PASS
    PublicNetworkContext -->|Records PDPA grants| PDPA
    PublicNetworkContext -->|Writes domain events in ACID tx| OUTBOX_IF
    PublicNetworkContext -->|Sends push & OTP SMS| NOTIFY_IF

    EmergencyContext -->|Reads citizen session| ID_PASS
    EmergencyContext -->|Logs handoff metadata| OUTBOX_IF
    EmergencyContext -.->|Optional alert if org_id present| TENANCY

    CommercialContext -.-x|STRICTLY ISOLATED\nNo shared tables, queues, wallets, or driver locks| PublicNetworkContext
```

---

## 2. Explicit Reuse vs. Do-Not-Reuse Contract

| Existing Asset | Decision | Boundary & Integration Rule |
|---|---|---|
| `passengers` table & `PASSENGER` JWT (`AuthGuard`) | **REUSE** | Citizens log in once using existing phone OTP/PIN and pass the same `PASSENGER` Bearer/cookie token to `/api/v1/network/citizen/*`. Never modify `passengers` table schema in Public migrations. |
| `user_consents` (`common/consent.ts`) | **REUSE via ACL** | Record Public-specific `consent_type` rows (`NETWORK_SHUTTLE_TERMS`, `NETWORK_ORG_MEMBERSHIP_SHARE`, `NETWORK_ACCESSIBILITY_PREF`). |
| `outbox_events` (`OutboxService`) | **REUSE via ACL** | Public services call `outboxService.recordEvent('PUBLIC_REQUEST', ...)` inside their own DB transactions; `OutboxService` publishes `NETWORK_*` events via Redis Pub/Sub to `AppGateway`. |
| `PushService` (FCM) & `SmsService` | **REUSE via ACL** | Used for provider OTP login and push notifications (`NETWORK_OFFER_NEW`), passing `public_providers.fcm_token` rather than `drivers.fcm_token`. |
| `lib/i18n.ts` (`apps/web-passenger`) | **REUSE** | Citizen `/network` UI uses existing TH/EN dictionary translation pattern. |
| `AdminAuthService` TOTP crypto (`common/totp.ts`, `common/pin-crypto.ts`) | **REUSE utility functions** | `NetworkOrgAuthService` reuses `verifyPin`, `hashPin`, `generateTotpSecret`, `verifyTotp` while keeping `public_org_members` separate from `admins`. |
| `drivers`, `driver_vehicles`, `driver_service_profiles`, `driver_active_assignments` | **DO NOT REUSE** | Public uses separate `public_providers`, `public_vehicles`, and `public_provider_active_assignments` (`ADR-001`). A person who drives commercial MOTO cannot receive Public shuttle jobs on their `driver` identity. |
| `FairQueueService` & `win:<id>:queue` | **DO NOT REUSE** | Fixed-route shuttles and org feeder vans do not use community motorbike win-queue scoring or geofences. |
| `TaxiMatchingService` | **DO NOT REUSE** | Relies on in-memory telemetry arrays, un-tenanted `driverRepo`, and DLT public-taxi flags. Public uses tenant-scoped `PublicDispatchService`. |
| `trips`, `stations`, `service_zones` | **DO NOT REUSE** | Commercial trips carry financial points, DLT meter rules, and MOTO/TAXI statuses. Public uses `public_service_requests`, `public_service_areas`, and `public_shuttle_routes`. |
| `CreditService`, `wallet`, `wallet_transactions`, `ledger_entries` | **DO NOT REUSE** | Community Shuttle rides are organization-funded (`0` THB / `0` points to citizens, `ADR-002`). Billing/contracts between GOZIPP and organizations happen off-ledger / invoicing reports. |
| `GET /api/v1/public/track/:token` | **DO NOT TOUCH** | Family trip-sharing links stay at `/api/v1/public/track/:token`; all Public Network routes live at `/api/v1/network/*` (`ADR-004`). |
| `AdminGuard` / `RolesGuard` (without `TenantGuard`) | **DO NOT REUSE for Orgs** | Standard Admin roles see global records. Organization staff MUST pass `NetworkOrgAuthGuard` + `TenantGuard` + PostgreSQL RLS (`R2`). |

---

## 3. Domain Context Responsibilities

### 3.1 Context 1: Commercial Mobility (Frozen)
- Owns commercial `MOTO` and `TAXI` rides, cash fares, GP 0% points (`trips.credits_used`), Omise top-ups, and DLT compliance.
- **Invariant**: No SQL query in `packages/api/network/**` may `INSERT`, `UPDATE`, or `DELETE` any table outside `public_*`, `outbox_events`, and `user_consents`.

### 3.2 Context 2: Shared Platform Kernel
- Provides stateless/cookie JWT verification (`JwtService`), PDPA consent writes, reliable event outbox, and outbound FCM/SMS adapters.
- **Auth ACL**: `AuthGuard` verifies signature cleanly and exposes `tokenFamily` (`PASSENGER` vs `DRIVER` vs `ADMIN` vs `NETWORK_PROVIDER` vs `NETWORK_ORG_STAFF`) so Public controllers explicitly reject `DRIVER` tokens even if validly signed!

### 3.3 Context 3: GOZIPP Public Network (`COMMUNITY_SHUTTLE` Pilot)
- **Organization & Tenancy Subdomain**: Models municipalities, condominium juristic persons, and community associations (`public_organizations`), their staff (`public_org_members`), and resident eligibility (`public_citizen_memberships` for closed condos vs `OPEN_IN_ZONE` for municipal shuttles).
- **Shuttle Fleet & Provider Subdomain**: Manages organization-affiliated drivers/volunteers (`public_providers`), specialized low-speed/community vehicles (`EV_GOLF_SHUTTLE`, `VAN`, `MINIBUS`, `SEDAN`, `WHEELCHAIR_VAN`), documents/insurance expiry, and active work shifts (`public_provider_shifts`).
- **Dispatch & Run Subdomain**:
  - **Mode A (Fixed-Route Loop Shuttle)**: Stop progression along `public_shuttle_stops`, live ETA broadcasting, and anonymous stop boarding tallies.
  - **Mode B (Zone-Bounded On-Demand / Scheduled Shuttle)**: Door-to-gate / point-to-point pickup requests strictly inside `public_service_areas.boundary`, with durable timeout offers (`20s`) and atomic lock in `public_provider_active_assignments`.
- **Funding & SLA Reporting Subdomain**: Aggregates completed rides, fixed-route passenger boardings, missed-SLA requests (`NO_PROVIDER_AVAILABLE`), and vehicle shift hours per `organization_id` for sponsor billing & municipal transparency without touching passenger wallets.

### 3.4 Context 4: Emergency 1669 Info & Handoff (Decoupled Safety Aid — `ADR-003`)
- Accepts citizen's current GPS `(lat, lng, accuracy)` -> resolves human-readable Thai/English coordinates and nearest road/landmark -> returns a high-contrast Emergency Card featuring a one-tap `tel:1669` link + exact text to read to the National Institute for Emergency Medicine (สพฉ.) dispatcher.
- Records an audit trail in `public_emergency_handoff_logs` (`EMS_1669`) and, **only if** the user is inside an active partner organization's zone, emits an informational `NETWORK_EMERGENCY_DESK_ALERT` to that organization's `ORG_DISPATCHER` screen ("Resident triggered 1669 info card near Location X").
- **Hard Negative Boundary**: Never creates a `public_service_requests` row, never assigns a community shuttle driver as an emergency responder, and never stores patient medical symptoms/records.

---

## 4. Transactional Outbox Event Catalog

All asynchronous Socket.IO broadcasts and FCM pushes originate from `outbox_events` committed inside the mutating Postgres transaction:

| Aggregate Type | Event Type | Trigger | Downstream Consumers |
|---|---|---|---|
| `PUBLIC_REQUEST` | `NETWORK_REQUEST_CREATED` | `POST /api/v1/network/citizen/requests` commits `DISPATCHING` | `PublicDispatchService` starts Round 1 matching |
| `PUBLIC_REQUEST` | `NETWORK_OFFER_ISSUED` | Offer persisted in `public_dispatch_offers` | `AppGateway` (`network:provider:<id>`) + `PushService` FCM alert |
| `PUBLIC_REQUEST` | `NETWORK_REQUEST_ASSIGNED` | `public_provider_active_assignments` insert succeeds | `AppGateway` (`network:request:<id>` & `network:org:<orgId>`) |
| `PUBLIC_REQUEST` | `NETWORK_PROVIDER_ARRIVED` | Provider verifies arrival at pickup | `AppGateway` + `PushService` to citizen |
| `PUBLIC_REQUEST` | `NETWORK_REQUEST_COMPLETED` | Request reaches `COMPLETED` | `AppGateway` + reporting counter update |
| `PUBLIC_REQUEST` | `NETWORK_REQUEST_CANCELLED` | Citizen, Org dispatcher, or timeout expiry (`NO_PROVIDER_AVAILABLE`) | Releases active assignment lock + notifies parties |
| `PUBLIC_SHUTTLE_RUN` | `NETWORK_STOP_ARRIVED` | Provider arrives within stop geofence (`<= 60m`) | Broadcasts updated stop ETA to `network:route:<routeId>` |
| `PUBLIC_EMERGENCY` | `NETWORK_EMERGENCY_HANDOFF_LOGGED` | `POST /api/v1/network/citizen/emergency/1669-handoff` | Optional `NETWORK_EMERGENCY_DESK_ALERT` to `network:org:<orgId>` |
