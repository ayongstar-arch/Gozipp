# GOZIPP RTP - Phase 3: Routing / ETA Integration in Apps (DESIGN, READ-ONLY)

**Document ID:** GOZIPP-RTP-004
**Status:** PROPOSED — no code changed. Implementation starts only after explicit approval of this document.
**Labels:** VERIFIED = checked in code/repo, INFERRED = reasoned from code, PROPOSED = design choice.

## 1. Problem

VERIFIED (both apps):
- `apps/web-passenger/src/components/LiveMapView.tsx:123-170` and `apps/mobile-driver/src/components/LiveMapView.tsx:125-170`
  call the **public OSRM demo server** `https://router.project-osrm.org/route/v1/driving/...` from the browser to draw
  the trip polyline and derive display distance + ETA (`route.distance`, `route.duration`).
  - No SLA, shared demo rate limit, no privacy control; passenger/driver positions leave our infrastructure.
  - Falls back to a straight Haversine line when the call fails (3.5 s timeout).
- Both apps already render Leaflet (`react-leaflet`) with `Polyline`; expected coordinate order is `[lat, lng]`.
- `apps/web-passenger` proxies every `/api/v1/*` call to the Nest API through `src/app/api/v1/[...path]/route.ts`.
- Valhalla (Phase 1, Bangkok PoC container `:8002`, Thailand `:8003`) is running and supports `route` with
  `auto` and `motorcycle` costing; POC urban P95 133 ms (car) / 136 ms (motorcycle) — VERIFIED in RTP-003.
- Traffic-aware ETA service exists (Phase 2, `TrafficEtaService.estimate`, display-only, flag
  `TRAFFIC_INTELLIGENCE_ENABLED`, `appliesToFare:false`) — VERIFIED in commit `e2f7cea`.

VERIFIED (pricing isolation risk):
- `apps/web-passenger/src/features/booking/HomeView.tsx:104-180` computes a client-side taxi fare estimate
  (`dltRound(35 + distFare + delay*3)`) from its own straight-line heuristic.
- `packages/api/fare-estimation.service.ts:302-304,353` derives `durationMins` (fallback `distanceKm/25*60`) and feeds
  the DLT meter `calculateOfficialThaiTaxiMeter(distanceKm, durationMins, isLarge)`.
=> Routing output MUST NOT be wired into either of these. Traffic/routing ETA stays display-only.

## 2. Goal

Replace the public OSRM dependency with our own Valhalla behind one GOZIPP API endpoint, returning:
- routed polyline geometry for the map,
- route distance + free-flow duration,
- optional traffic-aware ETA (display only when the Phase 2 flag is on).

## 3. API contract (PROPOSED)

`POST /api/v1/routing/route` (Nest `RoutingController`, global prefix `api/v1`)

Request:
```json
{
  "waypoints": [
    { "lat": 13.7450, "lng": 100.5340 },
    { "lat": 13.7700, "lng": 100.5350 }
  ],
  "serviceType": "MOTO",
  "includeTraffic": true
}
```
- `waypoints`: 2–3 points, validated (`lat` -90..90, `lng` -180..180). 3 points = driver -> pickup -> destination
  (passenger view: driver -> my location -> destination).
- `serviceType`: `MOTO` -> Valhalla costing `motorcycle`; `TAXI` (and anything else) -> `auto`.
- `includeTraffic`: default `true`; ignored when the flag is off.

Response (200):
```json
{
  "source": "VALHALLA",
  "distanceKm": 2.81,
  "freeFlowMins": 9,
  "durationMins": 9,
  "trafficMins": 11,
  "delayMins": 2,
  "trafficFactor": 1.24,
  "trafficConfidence": "MEDIUM",
  "appliesToFare": false,
  "geometry": { "type": "LineString", "coordinates": [[100.534, 13.745], [ ... ]] },
  "fromCache": false,
  "generatedAt": "2026-12-15T00:00:00.000Z"
}
```
- `durationMins` = free-flow route time (Valhalla `trip.summary.time` seconds -> minutes, ceil, min 1).
- `trafficMins` = `TrafficEtaService` result (`freeFlowMins = durationMins`); equals `durationMins` when the flag is off.
- `geometry`: GeoJSON `[lng, lat]` LineString decoded from Valhalla `polyline6` server-side and simplified
  (Douglas-Peucker, ~5 m tolerance for city routes) to keep payload small. Apps convert to `[lat, lng]`.
- Failure: HTTP 503 `{ code: 'ROUTING_UNAVAILABLE' }` after a 3.5 s upstream timeout. Apps keep their existing
  straight-line / Haversine fallback (no hard dependency, same as today).

## 4. Backend design (PROPOSED)

New files (flat feature folder, matches `traffic/`):
- `packages/api/routing/routing.dto.ts` — `RouteRequestDto`, `RouteWaypointDto` (class-validator).
- `packages/api/routing/routing.service.ts` — `RoutingService`:
  - `getRoute(dto)` -> POST `${VALHALLA_URL}/route` with `{ locations, costing, directions_type: 'none' }`;
  - decode `polyline6`, simplify, compute `distanceKm`/`freeFlowMins` from `trip.summary`;
  - optional `TrafficEtaService.estimate({origin, destination, freeFlowMins})` (injected, same module registration);
  - in-memory TTL cache (30 s, max 500 entries, key = costing + rounded waypoints at ~4 decimals);
  - timeout 3500 ms; logs latency + errors, never throws raw upstream payload.
- `packages/api/routing/routing.controller.ts` — `@Controller('routing')`, `POST route`, `@UseGuards(AuthGuard)`.

Wiring:
- `packages/api/app.module.ts`: add `RoutingController`, `RoutingService` (traffic controller/service already wired).
- Env: `VALHALLA_URL` already read by the worker; reuse it. New optional `ROUTING_CACHE_TTL_SECONDS` (default 30).
- No DB tables, no migrations, no Redis keys (cache is in-process), no changes to auth, dispatch, trip lifecycle,
  pricing, wallet, or traffic ingest.

## 5. App changes (PROPOSED)

1. `apps/web-passenger/src/components/LiveMapView.tsx` and `apps/mobile-driver/src/components/LiveMapView.tsx`
   (near-identical files):
   - delete the `router.project-osrm.org` fetch block;
   - call `POST /api/v1/routing/route` (same-site proxy on web; API base on mobile) with the existing `routePoints`,
     `serviceType`; pass auth cookie/token as the other API calls do;
   - `geometry.coordinates` (lng,lat) -> `[lat, lng][]` for `Polyline`;
   - ETA badge: show `trafficMins` when it differs from `durationMins` (label e.g. "~11 นาที (Traffic)" via i18n copy);
     keep `propEta`/`propDistance` overrides untouched;
   - keep the existing Haversine fallback when the request fails.
2. Driver job offer / trip cards: **no change** — driver money rule (fare only on job offer card) untouched;
   no fare fields added or removed.
3. Mobile driver API base: reuse the existing helper used by other API calls (INFERRED: lives under
   `apps/mobile-driver/src/app/api/v1` / `lib`; verify at implementation time).

## 6. Invariants (must hold, checked in review)

- `fare-estimation.service.ts`, `MapService.getRoutingInfo`, `HomeView` fare math, DLT meter, pricing policy,
  `trips.fare` / `trips.credits_used` — **not modified** by this phase.
- No calls to Google Maps / HERE / TomTom; the public OSRM demo URL no longer appears in app source.
- Traffic ETA stays behind `TRAFFIC_INTELLIGENCE_ENABLED` (default off) and carries `appliesToFare:false`.
- Driver never sees money beyond the existing job offer card.

## 7. Tests / verification plan (PROPOSED)

- Unit (`packages/api/test/routing.test.cjs`): polyline6 decode + simplify, costing mapping, timeout -> 503,
  cache hit, traffic flag on/off (`trafficMins` vs `durationMins`), `appliesToFare:false`.
- E2E vs real Valhalla (`:8002`): `POST /api/v1/routing/route` 2-point MOTO and 3-point TAXI; geometry non-empty and
  starts/ends near requested waypoints; duration sane (city 2 km ≈ 5–15 min); traffic flag off/on.
- `tsc --noEmit -p packages/api` = 0 errors; `test:traffic`, `test:registration`, `test:pricing` still pass.
- `next build` for `@gozipp/driver` and web-passenger (`@gozipp/passenger` or workspace name); grep confirms
  `project-osrm.org` removed from `apps/`.

## 8. Decisions needed before implementation

- **D1 Geometry format**: GeoJSON LineString (lng,lat, simplified ~5 m) [recommended] vs encoded polyline6
  (smaller, needs a decoder in both apps).
- **D2 Auth**: endpoint requires a logged-in user `AuthGuard` [recommended] vs public (booking preview before login).
- **D3 Fare stays on current heuristic** (recommended; routing/ETA is display-only). Using Valhalla distance in the
  DLT meter or the client taxi estimate is a separate, pricing-affecting change and needs its own approval gate.
- **D4 Waypoint limit**: exactly 2–3 points [recommended] vs up to N points.
