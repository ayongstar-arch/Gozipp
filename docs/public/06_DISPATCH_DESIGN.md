# GOZIPP Public Architecture R1.0 — Dispatch & Fleet Scheduling Design

**Document ID:** `GOZIPP-PUBLIC-R1.0-DISPATCH-DESIGN`  
**Version:** R1.0  
**Pilot Domain:** `COMMUNITY_SHUTTLE` (`ADR-002`)  
**Resolves Risks:** `R4` (Isolated Provider Lock), `R5` (Durable Multi-Replica Offer Expiry), `R7` (Capacity Guardrails)

---

## 1. Dual Operational Modes for Community Shuttle

Community Shuttle deployments (condominiums, urban housing estates, municipalities / อปท.) require two distinct dispatch patterns on top of the same tenant fleet (`public_providers`, `public_vehicles`):

| Aspect | Mode A: Fixed-Route Loop Shuttle (`FIXED_ROUTE_RUN`) | Mode B: Zone-Bounded On-Demand / Scheduled (`ON_DEMAND_POOL`) |
|---|---|---|
| **Use Case** |Scheduled loop EV golf carts / municipal songthaew / campus loop buses running every `10–20 min` | Gate-to-building feeder requests, off-peak elderly pickup, accessible wheelchair van requests |
| **Provider Shift State** | `current_status = 'ON_ROUTE_RUN'` (excluded from on-demand job offers) | `current_status = 'IDLE'` -> `'BUSY'` when assigned (`public_provider_active_assignments`) |
| **Citizen Experience** | View live bus marker & ETA at every `public_shuttle_stops` stop; optional `STOP_PICKUP` flag alerts driver that someone is waiting at Stop `N` | Submit point-to-point pickup within `public_service_areas.boundary`; receive real-time shuttle assignment |
| **Telemetry & Reporting** | Geofenced stop arrival (`<= 60m`) + provider taps boarding headcount (`boardings_count`) for sponsor funding audit | Exact request timestamps (`requested_at`, `accepted_at`, `arrived_at`, `completed_at`) + wait-time SLA |

---

## 2. Mode B Request Lifecycle State Machine

```mermaid
stateDiagram-v2
    [*] --> SCHEDULED : "bookingMode = SCHEDULED (>15m ahead)"
    [*] --> DISPATCHING : "bookingMode = ON_DEMAND or STOP_PICKUP"

    SCHEDULED --> DISPATCHING : "PublicScheduledWorker (15m prior)"
    SCHEDULED --> CANCELLED_BY_CITIZEN : "Citizen cancels before dispatch"

    DISPATCHING --> ASSIGNED : "Provider accepts offer (atomic lock) or ORG_DISPATCHER manual assign"
    DISPATCHING --> CANCELLED_BY_CITIZEN : "Citizen cancels while searching"
    DISPATCHING --> NO_PROVIDER_AVAILABLE : "All rounds exhausted (notification to ORG_DISPATCHER)"

    ASSIGNED --> ARRIVED_PICKUP : "Provider geofence <= 100m & GPS accuracy <= 50m"
    ASSIGNED --> CANCELLED_BY_CITIZEN : "Citizen cancels"
    ASSIGNED --> CANCELLED_BY_ORG : "ORG_DISPATCHER cancels / reassigns"

    ARRIVED_PICKUP --> ON_BOARD : "Provider confirms citizen boarding"
    ARRIVED_PICKUP --> NO_SHOW : "Grace window (5m) elapsed without boarding"
    ARRIVED_PICKUP --> CANCELLED_BY_ORG : "ORG_DISPATCHER cancels"

    ON_BOARD --> COMPLETED : "Provider completes dropoff & releases lock"

    COMPLETED --> [*]
    CANCELLED_BY_CITIZEN --> [*]
    CANCELLED_BY_ORG --> [*]
    NO_PROVIDER_AVAILABLE --> [*]
    NO_SHOW --> [*]
```

---

## 3. Mode B On-Demand Matching, Durable Timeouts & Atomic Lock Sequence

This design explicitly eliminates **Stage 0 Risk `R5`** (in-process `setTimeout` offer expiry dropping timeouts across restarts or multiple API instances) and isolates **Risk `R4`** (`public_provider_active_assignments` is completely separate from commercial `driver_active_assignments`).

```mermaid
sequenceDiagram
    autonumber
    participant C as "Citizen PWA"
    participant API as "NetworkCitizenController"
    participant PG as "PostgreSQL + PostGIS"
    participant OUT as "Outbox & PublicDispatchService"
    participant RED as "Redis (network:*)"
    participant EXP as "PublicOfferExpiryWorker (2s)"
    participant P as "Provider PWA"

    C->>API: "POST /api/v1/network/citizen/requests (Idempotency-Key)"
    API->>PG: "ST_Covers(boundary, pickup/dropoff) + Membership & Daily Quota Check"
    API->>PG: "TX: INSERT public_service_requests (DISPATCHING) + INSERT outbox_events"
    API-->>C: "201 Created (0 THB / 0 points)"

    OUT->>PG: "Filter same org_id providers (ON_DEMAND_POOL, IDLE, GPS <= 180s, capacity >= count)"
    OUT->>OUT: "Deterministic Score = 0.60*distance + 0.25*idleMins + 0.15*vehicleFit"
    OUT->>PG: "INSERT public_dispatch_offers (OFFERED, expires_at = NOW() + 20s)"
    OUT->>RED: "ZADD network:offers:expiring <expiresAtMs> <offerId> (EX 86400)"
    OUT-->>P: "Socket.IO NETWORK_OFFER_NEW + FCM Push"

    alt Provider accepts within 20s
        P->>API: "POST /api/v1/network/provider/offers/:offerId/accept"
        API->>PG: "TX: SELECT request FOR UPDATE + Verify offer OFFERED & NOW() <= expires_at"
        API->>PG: "INSERT public_provider_active_assignments (UNIQUE provider_id & request_id)"
        API->>PG: "UPDATE offer = ACCEPTED, request = ASSIGNED, provider = BUSY"
        API->>RED: "ZREM network:offers:expiring <offerId>"
        API-->>P: "200 OK (Assignment Confirmed)"
        API-->>C: "Socket.IO NETWORK_REQUEST_STATUS (ASSIGNED)"
    else 20s expires without response (Multi-Replica Safe)
        EXP->>RED: "ZRANGEBYSCORE network:offers:expiring -inf <nowMs> LIMIT 0 25"
        EXP->>PG: "UPDATE public_dispatch_offers SET state='EXPIRED' WHERE id=ANY($1) AND state='OFFERED' AND expires_at <= NOW()"
        EXP->>RED: "ZREM network:offers:expiring <expiredIds>"
        EXP->>OUT: "Advance to next ranked candidate or next radius round"
    end
```

---

## 4. Candidate Filtering & Deterministic Scoring Rules

Every `PublicDispatchService` query enforces these mandatory predicates strictly inside the request's `organization_id`:
1. **Organization Match**: `public_providers.organization_id = req.organization_id` (zero cross-tenant matching).
2. **Account & Shift Eligibility**:
   - `public_providers.verification_status = 'APPROVED'` and license not expired (`license_expiry_date IS NULL OR license_expiry_date >= CURRENT_DATE`).
   - Open row in `public_provider_shifts` (`ended_at IS NULL AND shift_mode = 'ON_DEMAND_POOL'`).
   - `public_providers.current_status = 'IDLE'` AND no row in `public_provider_active_assignments`.
3. **Vehicle Fitness**:
   - Linked `public_vehicles` has `verification_status = 'VERIFIED'`, `is_active = TRUE`, insurance valid (`insurance_expiry_date >= CURRENT_DATE`).
   - `seat_capacity >= request.passenger_count`.
   - If `request.mobility_aid_needed = TRUE`, `wheelchair_slots >= 1`.
4. **GPS Freshness Gate**: `last_seen_at >= NOW() - INTERVAL '180 seconds'` (checked against Redis `network:org:<orgId>:provider:<id>:geo` or `public_providers.last_seen_at`).
5. **Progressive Radius Rounds**:
   - **Round 1**: `<= 1.5 km`, `20s` offer timeout
   - **Round 2**: `<= 3.0 km`, `20s` offer timeout
   - **Round 3**: Entire `public_service_areas.boundary` polygon, `25s` offer timeout
   - If Round 3 finishes with zero acceptance -> transition `public_service_requests.status = 'NO_PROVIDER_AVAILABLE'` and emit `NETWORK_DISPATCH_ALERT` to the organization dispatcher portal (`network:org:<orgId>`) so staff can call a standby vehicle or trigger manual `POST /org/requests/:id/assign`.

Ranking Score (0–100 scale, highest offered first):
- **Proximity Score (`60%`)**: `60 * (1 - MIN(distance_m, 8000) / 8000)`
- **Fairness / Idle Time (`25%`)**: `25 * (MIN(idle_minutes, 60) / 60)`
- **Vehicle Fit (`15%`)**: Prefer exact capacity match (`EV_GOLF_SHUTTLE` for 1–4 riders inside condo; reserve `WHEELCHAIR_VAN` when not needed by others unless no standard shuttle is available)

---

## 5. Mode A Fixed-Route Loop ETA & Stop-Pickup Flow

1. When a provider starts a `FIXED_ROUTE_RUN` shift for `route_id`:
   - `network:org:<orgId>:provider:<id>:geo` stores `{ lat, lng, heading, speedMps, routeId, currentStopSeq, ts }` with `EX 300`.
   - When `ST_Distance(provider_gps, stop.location) <= stop.geofence_radius_m` (default `60m`), the provider app sends `POST /runs/:shiftId/stops/:stopId/arrive` (de-duplicated per lap via `STOP_SEQ + 120s` cooldown).
   - Server projects ETA to downstream stops in order using circular loop geometry (`distanceRemainingKm / routeAvgSpeedKmh`, default `18 km/h` for condo EV shuttles / `25 km/h` for municipal vans) and broadcasts `NETWORK_SHUTTLE_POSITION` to `network:route:<routeId>`.
2. If a citizen taps **"รอรถที่ป้ายนี้ (`STOP_PICKUP`)"**, it creates a lightweight `public_service_requests` record (`booking_mode = 'STOP_PICKUP'`, `pickup_stop_id`) expiring automatically after the next shuttle passes that stop geofence (`COMPLETED`), giving drivers visibility of waiting residents without requiring them to take their eyes off the road to accept complex offers.

---

## 6. Crash Recovery & Scheduled Bookings

- **Worker Lock (No Duplicate Promotion)**: `PublicScheduledWorker` runs every `20s` across replicas using `SET network:scheduled:lock NX EX 18`. It scans `WHERE status = 'SCHEDULED' AND scheduled_for <= NOW() + INTERVAL '15 minutes'`, atomically updates `status = 'DISPATCHING'`, and enqueues matching.
- **Orphaned Lock Reconciliation**: Because `public_provider_active_assignments` has `UNIQUE(provider_id)` and `UNIQUE(request_id)`, canceling or completing a request ALWAYS deletes the assignment row inside the same DB transaction (`COMMIT`), preventing stranded providers.
