# GPLS — Passenger location sharing and pickup changes

Phase 1 technical design. **Status: approved by the owner on 2026-12-30, decisions D1–D5 as recommended.** Deployment needs a separate go-ahead.
Date: 2026-12-30. Based on branch `security/auth-hardening-onboarding-adminapi`.

One document replaces the eleven suggested files, so facts live in one place. It extends
[STAGE_4_LOCATION_PRIVACY.md](../stage-4/STAGE_4_LOCATION_PRIVACY.md), which stays the privacy authority.

Labels: **[exists]** verified in code, **[new]** proposed, **[decide]** needs the owner's decision (section 13).

## 1. Goal and scope

Help an assigned driver and a waiting passenger find each other, with the least personal data possible.

In scope:
1. The passenger can move the confirmed pickup point a short way after a driver accepts.
2. The passenger can share live position with the assigned driver while waiting.
3. The trip room follows the privacy policy after a trip ends.

Out of scope: a map in the driver app, routing engines, background GPS for passengers, any change to fares,
FairQueue, MOTO/TAXI matching, station geofences or trip states.

## 2. What already exists

| Capability | Where |
|---|---|
| Pickup point, address, landmark note | `trips.pickup_lat/lng/address/note` |
| Driver navigation link, copy, distance | `apps/mobile-driver/src/lib/geo.ts`, `driver/JobScreens.tsx` |
| Driver position to passenger | `DRIVER_LOCATION_UPDATE`, every 4 s |
| Trip access check | `PassengerService.canAccessTrip` |
| Reassignment removes the old driver at once | `AppGateway.moveTripRoom` (done, not deployed) |
| One job per driver, atomic reassignment | `AdminService.moveTripToDriver` (done, not deployed) |
| Consent records | `common/consent.ts`, table `user_consents` |
| Arrival check (100 m, 50 m accuracy, 60 s) | `DriverService.markDriverArrived` |

## 3. Conflicts with the existing privacy policy

Found while designing. The Phase 0 report wrongly said there was no retention rule to refer to.

| Policy | Today | Proposal |
|---|---|---|
| 3.1 Passenger location is only for matching, distance and arrival checks | Live sharing is a new purpose | Amend the policy, ask consent separately |
| 3.3 The trip room is destroyed when the trip ends | Members stay in the room | Fix in step 1 |
| 3.4 Exact home address notes are masked before acceptance | The offer card shows `pickup_note` and the exact pickup point before acceptance | **[decide]** D3 |

`/privacy` and `/terms` return 404 in production, so consent text has no document behind it. This blocks live sharing.

## 4. Architecture

```mermaid
flowchart LR
  P[Passenger web app] -- REST: change pickup --> API
  P -- Socket: live position --> GW[AppGateway]
  GW --> PLS[PassengerLocationService - new]
  API --> PLS
  PLS -- who is the driver now? --> DB[(PostgreSQL trips)]
  PLS -- latest point only, with TTL --> R[(Redis)]
  PLS -- distance only --> D[Room user:driverId]
  D --> DA[Driver app] -- link --> GM[Google Maps app]
```

One new service in the existing API. No new process, broker, database or dependency.

### Decisions

| # | Decision | Reason |
|---|---|---|
| ADR-1 | Send live data to `user:{driverId}`, never to `trip:{tripId}` | The recipient is read from the database for each update, so a stale room cannot leak it |
| ADR-2 | Send the driver distances, not coordinates | The driver screen has no map; the driver needs "35 m from the pickup point", not a track |
| ADR-3 | Keep only the latest point, in Redis, with a TTL | No history to protect, export or delete |
| ADR-4 | Four states instead of seven | Expired, revoked and completed behave the same: no access. The reason is stored separately |
| ADR-5 | No navigation-provider interface yet | One function builds one link. Add an interface with the second provider |
| ADR-6 | Pickup change does not change fare, distance or dispatch | Keeps pricing and matching untouched; the distance cap makes the difference negligible |

## 5. Live sharing

### States

```mermaid
stateDiagram-v2
  [*] --> NOT_STARTED
  NOT_STARTED --> ACTIVE: passenger taps share, consent and GPS allowed
  ACTIVE --> PAUSED: app hidden or GPS lost
  PAUSED --> ACTIVE: app visible again
  ACTIVE --> ENDED
  PAUSED --> ENDED
  ENDED --> ACTIVE: passenger taps share again, all checks repeated
```

ENDED reasons: `STOPPED`, `BOARDED`, `CANCELLED`, `COMPLETED`, `REASSIGNED`, `EXPIRED`.
Reassignment ends sharing: consent was for that driver. The passenger gets a one-tap prompt for the new driver.

### Rules checked by the server on START and on every UPDATE

1. Socket user is a passenger and `trips.passenger_id` is that user.
2. `trips.status` is `ACCEPTED` or `DRIVER_ARRIVED`, and `trips.driver_id` is set.
3. The session exists, is not ended, and its `driverId` equals `trips.driver_id`.
4. Coordinates are valid, accuracy is 100 m or better (policy section 2), and `capturedAt` is within 60 s of server time.
5. `capturedAt` is newer than the stored point. Equal or older points are dropped without an error.
6. At most one update every 3 s per trip.

START also needs a granted `LIVE_LOCATION` consent for the current policy version.
Missing an end event is safe: the next update fails rule 2 or 3, and the key expires.

### Redis

Key `trip:{tripId}:pax-live`, a hash: `state, driverId, startedAt, capturedAt, receivedAt, lat, lng, accuracyM`.
TTL 120 s, renewed by updates, never beyond 30 min after `startedAt`. Rule 5 and the write run in one small Lua script,
separate from the FairQueue scripts. ENDED deletes the key.

### Phone behaviour

- Sharing is offered, not automatic: a card appears when the driver is within 500 m.
- `watchPosition` runs only while ACTIVE. This is the one exception to "one-shot GPS" and stops with the session.
- Send when moved 10 m or more, or every 15 s, and never more often than every 5 s.
- The passenger app is a web app: GPS stops when the screen locks or the app is hidden. The app sends PAUSE and the
  driver sees "paused", not an old position presented as current.

### Driver screen

One line under the landmark note. No raw coordinates, no automatic reroute, no automatic arrival.

| Age of last point | Text |
|---|---|
| up to 30 s | ผู้โดยสารอยู่ห่างจุดรับ ~40 ม. |
| 30–90 s | ผู้โดยสารอยู่ห่างจุดรับ ~40 ม. (เมื่อ 1 นาทีที่แล้ว) |
| older, or PAUSED | ผู้โดยสารหยุดแชร์ตำแหน่งชั่วคราว |

Within 20 m of the pickup, or within the reported accuracy, show "ผู้โดยสารอยู่ที่จุดรับ" instead of a number.

## 6. Pickup change

`trips.pickup_*` stays the only navigation target.

Rules **[decide]** D1:
- Only while `ACCEPTED`. During `SEARCHING` the pickup drives dispatch, so the passenger cancels and books again. After arrival they use chat.
- At most 200 m from the **original** pickup, at most 3 changes. 200 m stays inside the 300 m ride-proof radius.
- Must stay in the same service zone. Fare, distance, points and assignment do not change.

One conditional update decides, so a double tap or a simultaneous arrival cannot apply twice:

```sql
UPDATE trips SET pickup_lat = $3, pickup_lng = $4, pickup_address = $5, pickup_note = $6,
       pickup_original = COALESCE(pickup_original, jsonb_build_object('lat', pickup_lat, 'lng', pickup_lng)),
       pickup_revision = pickup_revision + 1
 WHERE id = $1 AND passenger_id = $2 AND status = 'ACCEPTED' AND pickup_revision = $7
```

`trips.pickup_location` is left alone: booking never fills it and nothing reads it.

Then update `pickupLat/pickupLng` in the Redis hash `trip:{tripId}` and tell the driver.
Existing readers (arrival check, off-route check, ride proof, restored job) read `trips` and follow automatically.

Google Maps may already be guiding to the old point and cannot be corrected from outside. So the driver gets a push
notification, a voice prompt and a full-width notice with "นำทางไปจุดรับใหม่". The passenger sees
"คนขับรับทราบแล้ว" only after the driver taps it.

```mermaid
sequenceDiagram
  participant P as Passenger
  participant A as API
  participant D as Driver app
  P->>A: POST pickup (revision 0)
  A->>A: conditional update, revision 1
  A-->>P: 200, revision 1
  A->>D: TRIP_PICKUP_CHANGED + push
  D->>A: TRIP_PICKUP_ACK (revision 1)
  A->>P: TRIP_PICKUP_ACK
  D->>D: open Google Maps to the new point
```

## 7. Contracts

Names follow the project's upper-case socket events and REST paths.

REST, passenger session required:

| Method | Path | Body | Errors |
|---|---|---|---|
| POST | `/api/v1/passenger/ride/:tripId/pickup` | `lat, lng, address?, note? (≤200), revision` | 400 too far or limit reached, 404 not own trip, 409 status or revision changed |

`GET /api/v1/passenger/ride/:tripId/status` also returns `pickup` and `pickupRevision`. Additive.

Socket, client to server. Each returns an acknowledgement `{ ok, code? }`:

| Event | From | Payload |
|---|---|---|
| `PASSENGER_LIVE_START` | passenger | `tripId, acceptConsent?` |
| `PASSENGER_LIVE_UPDATE` | passenger | `tripId, lat, lng, accuracyM, capturedAt` |
| `PASSENGER_LIVE_PAUSE` / `PASSENGER_LIVE_STOP` | passenger | `tripId` |
| `TRIP_PICKUP_ACK` | driver | `tripId, revision` |

Socket, server to one user:

| Event | To | Payload |
|---|---|---|
| `PASSENGER_LIVE` | assigned driver | `tripId, state, fromPickupM, accuracyM, capturedAt` |
| `PASSENGER_LIVE_ENDED` | driver and passenger | `tripId, reason` |
| `TRIP_PICKUP_CHANGED` | assigned driver | `tripId, revision, pickup { lat, lng, address, note }` |
| `TRIP_PICKUP_ACK` | passenger | `tripId, revision` |

Codes: `NOT_ALLOWED`, `CONSENT_REQUIRED`, `STALE`, `LOW_ACCURACY`, `TOO_FAST`, `ENDED`, `DISABLED`, `UNAVAILABLE` (Redis or no answer).

REST added while building, all under `/api/v1/passenger/ride`: `GET active` (return to the ride after the app is reopened), `GET live-location` (`enabled`, `consented`), `POST live-location/withdraw`.
`NOT_ALLOWED` is the same for "no such trip" and "not yours", so trip ids cannot be probed.

## 8. Who may do what

| Action | Passenger of trip | Assigned driver | Previous or other driver | Staff |
|---|---|---|---|---|
| Start, send, pause, stop sharing | yes | no | no | no |
| Receive live distance | own state only | while ACCEPTED or DRIVER_ARRIVED | no | no |
| Change pickup | while ACCEPTED | no | no | no |
| Read pickup | yes | yes | no | existing admin rules |

Staff do not see live passenger position. SOS keeps its own existing path.

## 9. Data model

Two nullable or defaulted columns and one table, added by `database-migration.service.ts`, no rewrite of existing rows:

```sql
ALTER TABLE trips ADD COLUMN IF NOT EXISTS pickup_revision INT NOT NULL DEFAULT 0;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS pickup_original JSONB;
CREATE TABLE IF NOT EXISTS trip_location_events (
  id BIGSERIAL PRIMARY KEY,
  trip_id UUID NOT NULL,
  actor_id UUID,
  event VARCHAR(30) NOT NULL,   -- LIVE_START, LIVE_END, PICKUP_CHANGED, ACCESS_DENIED
  reason VARCHAR(30),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

The table never holds coordinates. Retention **[decide]** D4, proposal 90 days.
`user_consents` gets a new `consent_type`, `LIVE_LOCATION`; its structure does not change.
Coordinates are not written to logs. Access-denied rows are limited to one per user and trip per minute.

## 10. Failures

| Failure | Result |
|---|---|
| GPS denied, off, or worse than 100 m | Sharing is not offered as working; pickup point and note still guide the driver |
| Redis down | Live sharing says unavailable. Booking, trips and pickup change keep working |
| Network lost | Driver sees the age of the last point; old points are dropped on return, not replayed |
| Duplicate or late updates | Dropped by rule 5 |
| Two passenger devices | Newest `capturedAt` wins |
| Google Maps missing | The same link opens in the browser; copy coordinates remains |
| Driver restarts the app | Restored job carries the current pickup and revision |

Reliability item to confirm first: the passenger socket has no handler for `AUTH_ERROR`. The access cookie lasts 15 min,
and Socket.IO does not reconnect by itself after a server-side disconnect. The app reconnects only when it next sends
something, and an expired cookie would be refused again. A passenger who only watches the screen may therefore stop
getting updates until the page reloads. Read from code, not reproduced.

## 11. Tests and targets

Automated, against the real API with throwaway PostgreSQL and Redis, as for reassignment:
- Security: other passenger, other driver, previous driver after reassignment, ended session, expired session, guessed trip id, missing consent.
- Order: duplicate, older, future and too-frequent updates; two devices.
- Pickup: 200 m limit from the original after several small moves, fourth change, wrong revision, change against arrival at the same moment, fare unchanged.
- Lifecycle: each ENDED reason; nothing reaches the driver afterwards; the room is empty after completion and cancellation.
- Regression: existing trip, taxi, FairQueue, scheduled ride, pass and admin suites.

On two real phones: lock screen, switch app, weak GPS indoors, push while Google Maps is in front.

| Target (not measured yet) | Value |
|---|---|
| Update to driver, P95 on 4G | ≤ 2 s |
| Unauthorised deliveries | 0 |
| Extra points delivered to the old driver after reassignment commits | 0, except one already in flight |
| Battery during 10 min of sharing | ≤ 3% |

## 12. Delivery and rollback

| Step | Content | Can ship alone |
|---|---|---|
| 0 | Deploy the reassignment fix that is already done | yes |
| 1 | Close trip rooms at the end of a trip; passenger socket recovery; landmark note only after acceptance (D3). **Done locally 2026-12-30, not deployed** | yes |
| 2 | `/privacy` and `/terms` pages, policy amendment, consent type | yes, text from the owner |
| 3 | Pickup change | yes |
| 4 | Live sharing, off by default (`PASSENGER_LIVE_LOCATION_ENABLED=false`) | after step 2 |
| 5 | Two-phone test, then turn it on | — |

Status 2026-12-30: steps 1 to 4 are built and tested locally, not deployed. Step 5 needs two real phones. `/privacy` and `/terms` are drafts until a lawyer approves them (`LEGAL_APPROVED` in `LegalPage.tsx`).

Rollback: turn the flag off, or deploy the previous image. New columns are ignored by old code, so no down migration is needed.

Files: `passenger-location.service.ts` (new), `app.gateway.ts`, `passenger.service.ts`, `passenger.controller.ts`,
`driver.service.ts`, `dtos.ts`, `entities/trip.entity.ts`, `app.module.ts`, `common/consent.ts`, `common/push.service.ts`,
`database/database-migration.service.ts`; passenger `TrackingView.tsx`, `useRide.ts`, `rideStore.ts`, `services/socket.ts`,
`i18n.ts`, pages `/privacy` and `/terms`; driver `DriverApp.tsx`, `JobScreens.tsx`; tests.

## 13. Decisions needed

| # | Question | Recommendation |
|---|---|---|
| D1 | Pickup change: up to 200 m from the original, 3 times, only before the driver arrives, same fare? | Yes |
| D2 | Allow continuous passenger GPS only while waiting, only after a tap, driver sees distance as text? | Yes |
| D3 | Landmark note before acceptance: keep, or show only after acceptance as the policy says? | After acceptance; keep pickup area and distance on the offer |
| D4 | Keep sharing events (no coordinates) for how long? | 90 days |
| D5 | Who supplies the privacy policy and terms text? | Claude drafts, the owner has a lawyer review |
