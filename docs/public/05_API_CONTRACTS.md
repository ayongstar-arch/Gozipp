# GOZIPP Public Architecture R1.0 — API & Real-Time Contracts

**Document ID:** `GOZIPP-PUBLIC-R1.0-API-CONTRACTS`  
**Version:** R1.0  
**Base Prefix:** `/api/v1/network/*` (`ADR-004` — preserves `GET /api/v1/public/track/:token`)  
**Resolves Risks:** `R2` (Tenant Isolation), `R3` (1669 Non-Dispatch Disclaimer), `R6` (Namespace Collision), `R7` (Throttling)

---

## 1. Global API Conventions

| Convention | Standard |
|---|---|
| **Base Path** | `/api/v1/network` divided into `citizen`, `provider`, `org`, and `platform` controllers |
| **Kill Switch** | Every controller/gateway handler sits behind `NetworkEnabledGuard`; when `NETWORK_PUBLIC_ENABLED !== 'true'`, returns `503 Service Unavailable` (`NETWORK_DISABLED`) |
| **Idempotency** | Mutating creation/action endpoints require `Idempotency-Key` header (UUIDv4, max 64 chars) |
| **DTO Validation** | Global `ValidationPipe` (`whitelist: true`, `forbidNonWhitelisted: true`); client-supplied `organizationId` in bodies is rejected on tenant-scoped routes (`orgId` comes strictly from JWT) |
| **Pagination** | Cursor-based (`?cursor=<opaque>&limit=20`, max `100`) on list endpoints (`requests`, `audit-logs`, `memberships`) |

Standard Error Envelope:
```json
{
  "statusCode": 403,
  "errorCode": "NETWORK_TENANT_ACCESS_DENIED",
  "message": "คุณไม่ได้เป็นสมาชิกที่ได้รับการอนุมัติสำหรับรถรับส่งโครงการนี้",
  "correlationId": "req-8c4f1d2a",
  "timestamp": "2026-12-02T15:00:00.000Z"
}
```

---

## 2. Citizen API (`/api/v1/network/citizen/*`)

**Guard Stack:** `NetworkEnabledGuard` -> `AuthGuard` (`tokenFamily = 'PASSENGER'`; rejects `DRIVER` tokens with `403`) -> `NetworkThrottler('network-citizen', 30/min)`

| Method & Path | Summary | Auth / Consent Gate | Rate Limit |
|---|---|---|---|
| `GET /api/v1/network/citizen/organizations/nearby?lat=&lng=` | Discover active Community Shuttles & fixed routes whose polygon covers `(lat, lng)` (or within `500m`) | `PASSENGER` JWT | `30/min` |
| `POST /api/v1/network/citizen/memberships/join` | Request/activate condo or closed-community resident membership via unit/invite code | `PASSENGER` + `NETWORK_ORG_MEMBERSHIP_SHARE` consent | `10/min` |
| `GET /api/v1/network/citizen/organizations/:orgId/routes` | List active fixed-loop routes, timetables, and stop coordinates for an accessible org | `PASSENGER` + Org access check | `30/min` |
| `GET /api/v1/network/citizen/routes/:routeId/live` | Get live shuttle GPS coordinates, bearing, active shift count, and next-stop ETAs | `PASSENGER` + Org access check | `30/min` |
| `POST /api/v1/network/citizen/requests` | Submit sponsored Community Shuttle request (`ON_DEMAND`, `STOP_PICKUP`, or `SCHEDULED`), **`0` points / `0` THB** | `PASSENGER` + `NETWORK_SHUTTLE_TERMS` consent + `Idempotency-Key` | `10/min` |
| `GET /api/v1/network/citizen/requests/:id` | Fetch citizen's own request status, assigned shuttle plate, and arrival verification | `PASSENGER` (`passenger_id = jwt.sub`) | `30/min` |
| `POST /api/v1/network/citizen/requests/:id/cancel` | Cancel pending/assigned request (`reason` optional) and release provider lock atomically | `PASSENGER` (`passenger_id = jwt.sub`) | `10/min` |
| `POST /api/v1/network/citizen/emergency/1669-handoff` | Format WGS84 coordinates + address card for dialing `1669`, log audit record, alert tenant desk if inside zone | `PASSENGER` JWT (never gated on org membership!) | `20/min` |

### Sample Request/Response: `POST /api/v1/network/citizen/requests`
```json
// Request
{
  "organizationId": "8f2b1c90-4a1e-4d90-9c22-112233445566",
  "bookingMode": "ON_DEMAND",
  "pickupLat": 13.6152,
  "pickupLng": 100.7150,
  "dropoffLat": 13.6198,
  "dropoffLng": 100.7211,
  "pickupAddress": "อาคาร B คอนโดพาร์ควิว",
  "dropoffAddress": "ปากซอย BTS/จุดต่อรถถนนใหญ่",
  "passengerCount": 1,
  "mobilityAidNeeded": false
}

// Response (201 Created)
{
  "requestId": "req-550e8400-e29b-41d4-a716-446655440000",
  "organizationId": "8f2b1c90-4a1e-4d90-9c22-112233445566",
  "domainType": "COMMUNITY_SHUTTLE",
  "bookingMode": "ON_DEMAND",
  "status": "DISPATCHING",
  "funding": {
    "sponsoredBy": "นิติบุคคลคอนโดพาร์ควิว",
    "citizenFeeThb": 0,
    "citizenPointsCharged": 0
  },
  "requestedAt": "2026-12-02T15:10:00.000Z"
}
```

### Sample Response: `POST /api/v1/network/citizen/emergency/1669-handoff`
```json
{
  "handoffId": "emg-991a2b3c-0001-4000-8000-000000000001",
  "dialNumber": "1669",
  "telUri": "tel:1669",
  "coordinates": {
    "lat": 13.615241,
    "lng": 100.715032,
    "accuracyMeters": 12
  },
  "resolvedAddress": "ซอยบางพลีนิเวศน์ 4 ต.บางพลีใหญ่ อ.บางพลี จ.สมุทรปราการ",
  "nearestLandmark": "หน้าอาคาร B คอนโดพาร์ควิว",
  "orgDeskNotified": true,
  "disclaimerTh": "ระบบนี้แสดงพิกัดเพื่อช่วยแจ้งเหตุต่อสายด่วน 1669 เท่านั้น แอปพลิเคชันไม่ได้จัดส่งรถพยาบาลหรือทีมกู้ชีพโดยตรง โปรดกดโทร 1669 ทันที",
  "disclaimerEn": "Coordinate assistance only. No ambulance has been dispatched by the app. Call 1669 immediately."
}
```

---

## 3. Provider API (`/api/v1/network/provider/*`)

**Guard Stack:** `NetworkEnabledGuard` -> `NetworkProviderAuthGuard` (`tokenFamily = 'NETWORK_PROVIDER'`; commercial `DRIVER` tokens rejected with `403`) -> `TenantGuard` (binds `jwt.orgId`)

| Method & Path | Summary | Idempotency / Lock Behavior |
|---|---|---|
| `POST /api/v1/network/provider/auth/request-otp` | Request OTP for pre-enrolled `public_providers.phone` | Enforces same IP & SMS budget guard |
| `POST /api/v1/network/provider/auth/verify-otp` | Verify OTP & set first PIN / unlock device | Issues `NETWORK_PROVIDER` JWT (`orgId` claim) |
| `POST /api/v1/network/provider/auth/login-pin` | Authenticate Public provider with 6-digit PIN | Issues 1h access + rotated refresh token |
| `POST /api/v1/network/provider/shifts/start` | Start `FIXED_ROUTE_RUN` or `ON_DEMAND_POOL` shift with verified org `vehicleId` | Verifies `verification_status = 'APPROVED'` & valid insurance date |
| `POST /api/v1/network/provider/shifts/end` | End active shift (blocked while `BUSY` on active assignment) | Updates shift duration & sets provider `OFFLINE` |
| `POST /api/v1/network/provider/location` | Stream GPS ping `(lat, lng, heading, accuracy)` | `20/min` throttle; updates Redis `network:org:<orgId>:provider:<id>:geo` (TTL `300s`) |
| `POST /api/v1/network/provider/runs/:shiftId/stops/:stopId/arrive` | Record stop visit (`<= 60m` geofence check) & recompute loop stop ETAs | Emits `NETWORK_SHUTTLE_POSITION` & `NETWORK_STOP_ARRIVED` |
| `POST /api/v1/network/provider/runs/:shiftId/boardings` | Increment anonymous boarding/alighting headcount (`deltaCount`) at current stop | Feeds municipal/condo funding ridership metrics |
| `POST /api/v1/network/provider/offers/:offerId/accept` | Accept on-demand offer within `expires_at` | Atomic `INSERT INTO public_provider_active_assignments`; `409 Conflict` if superseded |
| `POST /api/v1/network/provider/offers/:offerId/reject` | Decline offer explicitly with optional reason | Marks offer `REJECTED` & triggers immediate next-candidate offer |
| `POST /api/v1/network/provider/requests/:id/arrive` | Verify arrival at pickup (`<= 100m`, GPS accuracy `<= 50m`) | Transitions `ASSIGNED` -> `ARRIVED_PICKUP` |
| `POST /api/v1/network/provider/requests/:id/board` | Confirm citizen boarded shuttle | Transitions `ARRIVED_PICKUP` -> `ON_BOARD` |
| `POST /api/v1/network/provider/requests/:id/complete` | Complete request & atomically delete `public_provider_active_assignments` row | Transitions `ON_BOARD` -> `COMPLETED`, resets provider to `IDLE` |

---

## 4. Organization Portal API (`/api/v1/network/org/*`)

**Guard Stack:** `NetworkEnabledGuard` -> `NetworkOrgAuthGuard` (`tokenFamily = 'NETWORK_ORG_STAFF'`, `mfa: true`) -> `TenantGuard` + `TenantRlsInterceptor` (`SET LOCAL app.current_org_id`) -> `OrgRolesGuard` (`ORG_ADMIN`, `ORG_DISPATCHER`, `ORG_VIEWER`)

| Method & Path | Summary | Minimum Org Role |
|---|---|---|
| `POST /api/v1/network/org/auth/login` | Username + password check; returns MFA challenge or setup token | Public (pre-auth) |
| `POST /api/v1/network/org/auth/mfa/verify` | Verify 6-digit TOTP and set HttpOnly cookie + CSRF/session | Pre-auth challenge |
| `POST /api/v1/network/org/auth/mfa/activate` | First-time mandatory TOTP enrollment | Pre-auth setup |
| `GET / POST / PATCH /api/v1/network/org/service-areas` | Manage GeoJSON polygon boundaries & operating hours | `GET`: `ORG_VIEWER`, Mutate: `ORG_ADMIN` |
| `GET / POST / PATCH /api/v1/network/org/routes` & `POST /routes/:id/stops` | Configure fixed-loop routes, timetables, and stop geofences | `GET`: `ORG_VIEWER`, Mutate: `ORG_ADMIN` |
| `GET / POST / PATCH /api/v1/network/org/providers` | Register, approve, or suspend organization shuttle drivers | `GET`: `ORG_DISPATCHER`, Mutate: `ORG_ADMIN` |
| `GET / POST /api/v1/network/org/vehicles` & `POST /vehicles/:id/verify` | Add vehicles, upload insurance/inspection docs, verify eligibility | `GET`: `ORG_DISPATCHER`, Verify: `ORG_ADMIN` |
| `GET / POST /api/v1/network/org/memberships` | Review/approve/revoke resident access (`MEMBERS_ONLY` condos) | `ORG_DISPATCHER` |
| `GET /api/v1/network/org/dispatch/live` | Live fleet positions, active fixed-route loops, pending requests, 1669 alerts | `ORG_VIEWER` (`PII masked`) / `ORG_DISPATCHER` |
| `POST /api/v1/network/org/requests/:id/assign` | Manual dispatcher override to assign an `IDLE` org provider | `ORG_DISPATCHER` (audited in `public_audit_logs`) |
| `GET /api/v1/network/org/reports/funding-utilization?from=&to=&format=json|csv` | Export ridership, boardings per stop, completed trips, average wait time, missed SLA | `ORG_VIEWER` (read-only) |
| `GET /api/v1/network/org/audit-logs` | Tenant-scoped governance log query | `ORG_ADMIN` / `ORG_VIEWER` |

---

## 5. Platform Admin API (`/api/v1/network/platform/*`)

**Guard Stack:** `AuthGuard` + `RolesGuard('SUPER_ADMIN')` (platform-wide provisioning only; does NOT expose raw citizen trip PII unnecessarily)

| Method & Path | Summary |
|---|---|
| `GET / POST / PATCH /api/v1/network/platform/organizations` | Create/update partner organizations, set `max_active_vehicles`, `max_daily_requests`, `funding_model`, `is_active` |
| `POST /api/v1/network/platform/organizations/:orgId/bootstrap-admin` | Create initial `ORG_ADMIN` credential (forces TOTP enrollment on first login) |
| `POST /api/v1/network/platform/feature-flags` | Toggle `NETWORK_PUBLIC_ENABLED` kill switch (replaces restart with immediate Redis + audit update) |

---

## 6. Socket.IO Real-Time Contract (`network:*` Namespace / Rooms)

Reuses existing Socket.IO gateway & Redis adapter with strict room separation:

| Room Name | Who May Join (Verified in `handleConnection`) | Emitted Events (`Server -> Client`) |
|---|---|---|
| `network:route:<routeId>` | Authenticated `PASSENGER` (if org access valid), `ORG_STAFF` (`jwt.orgId` owns route), assigned `PROVIDER` | `NETWORK_SHUTTLE_POSITION` (`lat`, `lng`, `heading`, `nextStopId`, `stopEtas[]`), `NETWORK_STOP_ARRIVED` |
| `network:provider:<providerId>` | Authenticated `NETWORK_PROVIDER` (`jwt.sub === providerId`) | `NETWORK_OFFER_NEW`, `NETWORK_OFFER_EXPIRED`, `NETWORK_REQUEST_CANCELLED` |
| `network:request:<requestId>` | Request owner `PASSENGER`, assigned `NETWORK_PROVIDER`, org `ORG_DISPATCHER` | `NETWORK_REQUEST_STATUS` (`status`, `providerSummary` — no personal phone!), `NETWORK_PROVIDER_LOCATION` |
| `network:org:<orgId>` | Authenticated `NETWORK_ORG_STAFF` (`jwt.orgId === orgId`) | `NETWORK_LIVE_SNAPSHOT_DELTA`, `NETWORK_DISPATCH_ALERT`, `NETWORK_EMERGENCY_DESK_ALERT` (`1669` info notice) |
