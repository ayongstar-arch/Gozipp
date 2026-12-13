# GOZIPP-DAR-G2-001 — Detailed Technical Design

**Gate:** G2 (Detailed Technical Design)
**Design of:** `GOZIPP-DAR-DS-001` R1.0 + `G1-CORE-PRESERVATION-AUDIT.md`
**Date:** 2026-12-13
**Status:** Proposed — ต้องอนุมัติก่อน G3
**Changes in this document:** Design only. Source code NONE · Database NONE · Redis NONE

---

## 1. Architecture Decision Records

| ID | Decision | Rationale | Reversibility |
|---|---|---|---|
| ADR-D1 | Disaster = **bounded context ที่ 5** ของ GOZIPP Public | กันข้อมูลซ้ำ (G1 §3), ใช้ RLS/audit/consent ชุดเดียว | ต่ำ (แก้ภายหลังไม่ได้) |
| ADR-D2 | แกนข้อมูล = `public_service_requests` + `public_service_assignments` (`domain='DISASTER'`) | 9 ใน 11 entity มีแล้ว | ปานกลาง |
| ADR-D3 | Capability อยู่ในตารางใหม่ `public_provider_capabilities` | ไม่แตะ shared enum `VERIFICATION_TYPES` | สูง |
| ADR-D4 | RBAC ใช้ `OrgRole` ที่มีอยู่ (`ORG_ADMIN`/`ORG_DISPATCHER`/`ORG_VIEWER`) | `ORG_DISPATCHER` มีอยู่แล้ว, ไม่แตะ `enum UserRole` | สูง |
| ADR-D5 | Hazard = **fail-closed**, MVP รับข้อมูลจาก Dispatcher/ทีมภาคสนามผ่าน adapter | ไม่มีแหล่งราชการที่ยืนยันได้ → §7.4 บังคับให้แสดง "ยังไม่ยืนยัน" | สูง (เสียบ adapter ทีหลัง) |
| ADR-D6 | Shelter/Relief = ตาราง `public_shelters` (kind) ไม่ยัดใน `public_service_areas` | ต้องมี capacity/occupancy/observed_at ที่ service_area ไม่มี | สูง |

**Token families ที่ใช้ (ไม่สร้างใหม่):** `PASSENGER` (ประชาชน), `NETWORK_PROVIDER` (ทีม), `NETWORK_ORG_STAFF` (Dispatcher/Org), `ADMIN`

---

## 2. Module Layout

```
packages/api/disaster-response/
  disaster-response.module.ts
  disaster-response.constants.ts        # statuses, capabilities, weights, priorities
  disaster-response.dtos.ts
  disaster-incident.service.ts          # create / verify / prioritize / refer / close
  disaster-dispatch.service.ts          # proposals + assignment transitions
  disaster-safety-gate.service.ts       # fail-closed evaluation
  disaster-capability.service.ts        # capability CRUD + expiry
  disaster-availability.service.ts      # operational availability (5 states)
  disaster-hazard.service.ts            # hazard zones
  disaster-alert.service.ts             # §10 alerts + governance
  disaster-location.service.ts          # shelters / relief points
  disaster-notify.service.ts            # wrapper: PushService / SmsService (ไม่สร้าง transport ใหม่)
  disaster-map.service.ts               # map layers for Command Center
  disaster-retention.service.ts         # PDPA sweep (unref interval)
  disaster-migration.service.ts         # idempotent boot DDL + RLS
  disaster-response.gateway.ts          # namespace '/disaster'  ← ใหม่ ไม่แตะ app.gateway.ts
  disaster-citizen.controller.ts        # /disaster/me
  disaster-provider.controller.ts       # /disaster/provider
  disaster-org.controller.ts            # /disaster/org
  disaster-admin.controller.ts          # /disaster/admin
  disaster-public.controller.ts         # /disaster/public  (no PII)
  adapters/
    hazard-source.interface.ts
    manual-hazard-source.ts             # MVP: Dispatcher / field team
  entities/
    public-incident-details.entity.ts
    public-provider-capability.entity.ts
    public-provider-availability.entity.ts
    public-disaster-alert.entity.ts
    public-shelter.entity.ts
    public-hazard-zone.entity.ts

packages/api/database/migrations-disaster/
  1765000001000-D001CreateDisasterResponseTables.ts
  1765000002000-D002EnableDisasterRowLevelSecurity.ts
```

โครงเดียวกับ `hospital-wheelchair/` (16 ไฟล์, self-contained, RLS, migration service) — pattern ที่ทีมรู้จักแล้ว

---

## 3. Data Model (6 ตารางใหม่)

> DDL ด้านล่างเป็น design sketch — DDL จริงเขียนใน G3 ภายใต้ `migrations-disaster/`

### 3.1 `public_incident_details` (1:1 กับ service_request)
```
id                    uuid pk
request_id            uuid unique  → public_service_requests(id)
incident_state        varchar(30)  -- DAR 12 states (§6)
priority              varchar(4)   -- P1|P2|P3|P4
affected_count        int default 1
vulnerable_elderly    int default 0
vulnerable_children   int default 0
vulnerable_disabled   int default 0
vulnerable_medical    int default 0
reporter_is_victim    boolean default true      -- §5.3 บังคับแยกผู้แจ้ง/ผู้ประสบภัย
reporter_name         varchar(120) null
flood_depth_cm        int null
address_text          text null
geom                  geography(Point,4326)      -- PostGIS
client_request_id     uuid unique null          -- idempotency
verified_by           uuid null → admins(id)
verified_at           timestamptz null
verified_source       varchar(40) null          -- PHONE_CALL|FIELD_TEAM|SHELTER_CHECKIN|WALK_IN
referred_to           varchar(160) null
referred_at           timestamptz null
created_at / updated_at timestamptz
```
Index: `(incident_state)`, `(priority)`, GIST(`geom`), `(client_request_id)`

### 3.2 `public_provider_capabilities`
```
id, provider_id → public_providers(id)
capability   varchar(40)  -- GENERAL_SUPPORT|RELIEF_DELIVERY|GROUND_TRANSPORT|BOAT_EVACUATION|WATER_RESCUE|MEDICAL_SUPPORT
status       varchar(20)  -- PENDING|ACTIVE|EXPIRED|REVOKED
certificate_ref text null, issued_at, expires_at
verified_by uuid null, verified_at
UNIQUE(provider_id, capability)
```

### 3.3 `public_provider_availability`
```
id, provider_id unique → public_providers(id)
status      varchar(30)  -- OFFLINE|AVAILABLE|ASSIGNED|ON_MISSION|TEMPORARILY_UNAVAILABLE
reason      text null
lat, lng    double precision
geom        geography(Point,4326)
updated_at  timestamptz
```

**การแปลง 7 สถานะ §6.3 → 5 + 2 derived**
| DAR | ที่เก็บจริง |
|---|---|
| Offline / Available / Assigned / On Mission / Temporarily Unavailable | `public_provider_availability.status` |
| Completed | derived: assignment terminal (ไม่ใช่สถานะทีม) |
| Suspended | `public_providers.status` = SUSPENDED/REVOKED (admin lifecycle) |

### 3.4 `public_disaster_alerts`
```
id, category varchar(40)   -- 7 หมวด §10.1
title varchar(200), body text
area_geom geography(MultiPolygon,4326) null
source_name varchar(160), source_url text null
publisher_id uuid, publisher_kind varchar(20)  -- ORG|AUTHORITY|SYSTEM
confidence varchar(20)  -- OFFICIAL|VERIFIED|FIELD_REPORT|UNVERIFIED
status varchar(20)      -- DRAFT|PUBLISHED|EXPIRED|RETRACTED
published_at, expires_at, review_due_at
CONSTRAINT chk_authority_source CHECK (
  NOT (publisher_kind='AUTHORITY' AND status='PUBLISHED' AND source_name IS NULL)
)
```
CHECK นี้คือการบังคับ §10.2 ในระดับฐานข้อมูล — ห้ามประกาศเสมือนหน่วยรัฐถ้าไม่มีแหล่ง

### 3.5 `public_shelters`
```
id, kind varchar(20)   -- SHELTER|RELIEF_POINT|MEDICAL_POST
organization_id uuid null, name varchar(160)
address_text text, geom geography(Point,4326)
capacity int null, occupancy int null
status varchar(20)  -- OPEN|FULL|CLOSED
contact_phone varchar(20) null
source_name, observed_at, confidence   -- §9.2 ต้องมีแหล่ง+เวลา+ความน่าเชื่อถือ
verified_by uuid null, verified_at
```

### 3.6 `public_hazard_zone`
```
id, kind varchar(20)   -- FLOOD|DANGER|RESTRICTED|ROAD_CLOSED
geom geography(Polygon|MultiPolygon,4326)
severity smallint 1..3, passable boolean default false
source_name varchar(160), source_kind varchar(20)  -- OFFICIAL|FIELD_TEAM|DISPATCHER|ADAPTER
observed_at, expires_at
created_by uuid, created_at
```

### 3.7 RLS
ทุก 6 ตาราง: `ENABLE` + `FORCE ROW LEVEL SECURITY` ตาม pattern `migrations-public/M008`
- org-scoped policy: ใช้ `app.current_org_id`
- system path: `app.bypass_rls` ผ่าน `TenantRlsService.runWithDiscoveryRlsBypass`
- citizen path: query ผ่าน service ที่ผูก `passenger_id` จาก token เท่านั้น (ไม่เปิด bypass ให้ citizen)

**ห้ามแตะ:** `public_organizations`, `public_providers`, `public_service_requests`, `public_service_assignments`, `public_service_areas`, `public_audit_logs` (ใช้ของเดิม)

---

## 4. สองชั้นสถานะ (แก้ข้อ C8)

**หลักการ:** ชั้นล่าง = pipeline กลางที่ shuttle/hospital/residence ใช้ร่วม → ห้ามยืดเป็น 12 สถานะ
ชั้นบน = สถานะเฉพาะ disaster เก็บใน `public_incident_details.incident_state`

| DAR §8.1 (12) | `public_service_requests.status` | `incident_state` |
|---|---|---|
| Submitted | REQUESTED | SUBMITTED |
| Received | REQUESTED | RECEIVED |
| Under Verification | MATCHING | UNDER_VERIFICATION |
| Prioritized | MATCHING | PRIORITIZED |
| Awaiting Assignment | MATCHING | AWAITING_ASSIGNMENT |
| Assigned | ASSIGNED | ASSIGNED |
| In Progress | IN_PROGRESS | IN_PROGRESS |
| Assistance Delivered | IN_PROGRESS | DELIVERED |
| Resolved | COMPLETED | RESOLVED |
| Referred to Authority | UNFULFILLED \| COMPLETED | REFERRED |
| Cancelled | CANCELLED | CANCELLED |
| Unable to Complete | UNFULFILLED | UNABLE_TO_COMPLETE |

| DAR §8.2 (9) | `public_service_assignments.status` |
|---|---|
| Proposed | *ไม่บันทึก* — คำนวณสด (proposal ไม่ใช่ commitment) |
| Offered | ASSIGNED |
| Accepted | ACCEPTED |
| Rejected | DECLINED |
| En Route | EN_ROUTE |
| Arrived | **ARRIVED** (เพิ่ม) |
| Working | IN_PROGRESS |
| Completed | COMPLETED |
| Aborted | **ABORTED** (เพิ่ม) |

เพิ่ม 2 ค่าใน transition map ของ `dispatch.service.ts` — additive, shuttle ไม่เคยส่ง 2 ค่านี้ → พฤติกรรมเดิมไม่เปลี่ยน (ต้องมี regression test ยืนยัน)

---

## 5. Hybrid Dispatch (§7)

### 5.1 Hard filters (ไม่ผ่าน = ตัดออก ไม่มีการให้คะแนน)
1. `public_providers.status = 'ACTIVE'`
2. `availability.status = 'AVAILABLE'`
3. capability ที่ต้องการ = `ACTIVE` และ `expires_at` ไม่หมดอายุ
4. service area ครอบจุดเกิดเหตุ (`ST_DWithin` ตามรัศมี area)
5. อุปกรณ์ที่จำเป็นครบ (flag ต่อ capability)
6. ไม่ถูกระงับเฉพาะพื้นที่

### 5.2 Scoring 0–100
| องค์ประกอบ | น้ำหนัก |
|---|---|
| ความลึกของ capability ที่ตรง (ตรงเป๊ะ vs ใกล้อุตสาหกรรม) | 30 |
| ระยะทาง (normalize, ยิ่งใกล้ยิ่งได้) | **20 (สูงสุด)** |
| ความสดของพิกัด (`updated_at`) | 10 |
| ภาระงานปัจจุบัน (active assignments) | 15 |
| ความคุ้นเคยพื้นที่ (org/service area ตรงกับ incident) | 10 |
| ระยะห่างจาก hazard zone | 10 |
| ความเหมาะสมยานพาหนะ/อุปกรณ์ | 5 |

**บังคับตาม §7.1:** ระยะทางให้ได้มากสุด 20/100 → **เป็นเกณฑ์เดียวชนะไม่ได้เชิงคณิตศาสตร์**
Tie-break: `available_at` เก่าสุด

### 5.3 Override (§7.3)
Dispatcher เลือกทีมอื่นได้ → ต้องส่ง `reason` (ขั้นต่ำ 10 ตัวอักษร) → เขียน audit `DISASTER_ASSIGNMENT_OVERRIDE` พร้อม `proposal_snapshot` (jsonb ของผลจัดอันดับตอนนั้น) เพื่อตรวจย้อนหลังได้ว่าทำไมระบบเสนอใคร

---

## 6. Safety Gate (§7.4) — fail-closed

```
evaluate(incidentId, providerId) → {
  confirmed: boolean,
  checks: [
    { name: 'CAPABILITY',      status: 'PASS'|'FAIL'|'UNKNOWN', detail },
    { name: 'EQUIPMENT',       ... },
    { name: 'AREA_RISK',       ... },   // จาก public_hazard_zone
    { name: 'ROUTE_ACCESS',    ... },   // ต้องมี źródว่าถนนเปิด (ADR-D5)
    { name: 'AUTHORITY_COVERAGE', ... },// หน่วยงานในพื้นที่รับผิดชอบ
  ]
}
```
- `confirmed = true` ก็ต่อเมื่อ **ทุก check = PASS**
- มี `UNKNOWN` อย่างน้อย 1 → UI แสดง **"ยังไม่ยืนยันความปลอดภัย"** และปุ่มยืนยันการมอบหมายถูกล็อก
- ปลดล็อกได้เฉพาะ Dispatcher override + `reason` + audit `DISASTER_SAFETY_OVERRIDE`
- **ห้าม** ใช้ผลคำนวณเส้นทางของแผนที่เป็นหลักฐานความปลอดภัย (§7.4 วรรค 2)

---

## 7. Realtime — namespace `/disaster`

**ไม่แตะ `app.gateway.ts` หรือ `/network`**

Rooms: `disaster:incident:{id}` · `disaster:org:{id}` · `disaster:provider:{id}` · `disaster:admin`

| Event | ผู้รับ |
|---|---|
| `DISASTER_INCIDENT_CREATED` / `_UPDATED` | org, admin |
| `DISASTER_OFFER_NEW` / `_EXPIRED` | provider |
| `DISASTER_OFFER_ACCEPTED` / `_DECLINED` | org, admin |
| `DISASTER_TEAM_AVAILABILITY` | org |
| `DISASTER_SAFETY_UNCONFIRMED` | org, admin |
| `DISASTER_ALERT_PUBLISHED` / `_RETRACTED` | public room (P4) |

ทุก event มี `eventId` + `occurredAt` → client ทำ dedupe (§15 reliability)
Outbox: ใช้ `OutboxService` เดิมสำหรับ event ที่ต้องรับประกันการส่ง

---

## 8. Notification Matrix (§12)

| เหตุการณ์ | Push | SMS | In-app | หมายเหตุ |
|---|---|---|---|---|
| รับคำขอแล้ว | ✅ | – | ✅ | ห้ามบอกว่ามีทีมไปแล้ว |
| มีข้อเสนอทีม | ✅ | – | ✅ | ทีมเท่านั้น |
| ทีมตอบรับ | ✅ | ✅ | ✅ | §14: แจ้งได้เมื่อ ACCEPTED แล้วเท่านั้น |
| ยังไม่มีทีม เกิน 15 นาที | – | – | ✅ | ขึ้น Dispatcher console |
| P1 ค้างเกิน 5 นาที | ✅ | ✅ | ✅ | Dispatcher + Admin |
| ส่งต่อหน่วยงาน | ✅ | ✅ | ✅ | ระบุชื่อหน่วยงาน |
| Alert ใหม่ (P4) | ตาม subscription | – | ✅ | ไม่ยิง push ถ้า confidence=UNVERIFIED |

ไม่สร้าง transport ใหม่ — `disaster-notify.service.ts` เรียก `PushService` / `SmsService`

---

## 9. API Surface

| Method + Path | Guard | ใช้ทำ |
|---|---|---|
| `POST /disaster/me/requests` | PASSENGER | ส่งคำขอ (+idempotency) |
| `GET /disaster/me/requests` | PASSENGER | คำขอของฉัน |
| `GET /disaster/me/requests/:id` | PASSENGER | รายละเอียด (เฉพาะของตัวเอง) |
| `POST /disaster/me/incidents/:id/rate` | PASSENGER | ประเมินผล (optional P1) |
| `GET /disaster/public/alerts` | – (rate-limited) | alerts ที่ PUBLISHED + ไม่หมดอายุ |
| `GET /disaster/public/shelters` | – (rate-limited) | จุดพักพิง (ไม่มี PII) |
| `GET /disaster/provider/offers` | NETWORK_PROVIDER | งานที่ถูกเสนอ |
| `POST /disaster/provider/offers/:id/accept` | NETWORK_PROVIDER | รับงาน |
| `POST /disaster/provider/offers/:id/decline` | NETWORK_PROVIDER | ปฏิเสธ (+reason) |
| `POST /disaster/provider/availability` | NETWORK_PROVIDER | เปลี่ยนสถานะพร้อมรับ |
| `POST /disaster/provider/assignments/:id/progress` | NETWORK_PROVIDER | EN_ROUTE→ARRIVED→WORKING |
| `GET /disaster/org/incidents` | ORG_STAFF + `ORG_VIEWER` | คิวงาน |
| `POST /disaster/org/incidents/:id/verify` | + `ORG_DISPATCHER` | ตรวจสอบ/จัดลำดับ |
| `GET /disaster/org/incidents/:id/proposals` | + `ORG_DISPATCHER` | ข้อเสนอทีม |
| `POST /disaster/org/incidents/:id/assign` | + `ORG_DISPATCHER` | มอบหมาย (ต้องผ่าน Safety Gate) |
| `POST /disaster/org/incidents/:id/refer` | + `ORG_DISPATCHER` | ส่งต่อหน่วยงาน |
| `POST /disaster/org/incidents/:id/close` | + `ORG_DISPATCHER` | ปิด + หลักฐานผล |
| `POST /disaster/org/alerts` | + `ORG_DISPATCHER` | ร่าง/เผยแพร่ alert |
| `GET /disaster/admin/dashboard` | ADMIN | KPI §16 |
| `GET /disaster/admin/map` | ADMIN | layers §9.2 |

ทุก endpoint ใหม่ต้องอยู่ใต้ `NetworkEnabledGuard` (kill switch) — ปิดระบบ disaster ได้โดยไม่กระทบ MOTO/TAXI

---

## 10. PDPA / Retention (§13)

| Consent type (เพิ่มใน `NETWORK_CONSENT_TYPES`) | ใช้กับ |
|---|---|
| `DISASTER_TERMS` | ยอมรับเงื่อนไขก่อนส่งคำขอ |
| `DISASTER_LOCATION_SHARE` | แชร์พิกัดให้ทีม |
| `DISASTER_MEDICAL_INFO` | ข้อมูลสุขภาพ/ผู้ป่วย (sensitive) |

Consent บันทึกผ่าน `ConsentService` เดิม (`user_consents`) — ไม่สร้าง ledger ใหม่

| ข้อมูล | เก็บ | หลังหมดอายุ |
|---|---|---|
| พิกัดแม่นยำ + เบอร์ผู้แจ้ง | 90 วันหลังปิดเคส | anonymize (ปัดพิกัดเป็น centroid, เบอร์ → hash) |
| ข้อมูลสุขภาพ | 90 วัน | ลบ |
| ภาพหลักฐาน | 180 วัน (private bucket) | ลบ |
| Audit log | 2 ปี | เก็บ (ไม่ใช่ PII) |
| Alert | 1 ปีหลังหมดอายุ | archive |

`disaster-retention.service.ts` ใช้ interval `.unref()` แยก ไม่แก้ worker ของ public (กัน coupling)

---

## 11. Idempotency & Duplicate Submission (§15)

1. `client_request_id` (uuid จาก client) + `UNIQUE` index → ส่งซ้ำได้ผลลัพธ์เดิม
2. Duplicate detection: `requester_phone` เดียวกัน + `ST_DWithin(geom, 50m)` + ภายใน 10 นาที → คืน `incident_id` เดิมพร้อม `duplicate: true` (HTTP 200 ไม่สร้างใหม่)
3. Rate limit: 3 คำขอ/นาที/เบอร์

---

## 12. Capacity

| รายการ | ผล |
|---|---|
| ตารางใหม่ | 6 (+ index/GIST) — เล็กมาก |
| Memory | +40–60 MB ใน API container (448 MB / heap 320 MB) → ยอมรับได้ |
| Worker | 1 ตัว (retention, unref) + offer expiry ใช้ของเดิม |
| Container | **ไม่เพิ่ม** |
| Phase 3 (Command Center เต็มรูปแบบ) | ควรขึ้น 4 GB ก่อน |

---

## 13. Test Plan (§18 ข้อ 12)

| กลุ่ม | เทสต์ | เกณฑ์ผ่าน |
|---|---|---|
| State machine | ทุก transition ที่ถูก/ผิด (12×12 matrix) | invalid → 400, ไม่มี state ค้าง |
| Dispatch | hard-filter matrix 6 ข้อ + น้ำหนัก | ระยะใกล้สุดที่ capability ไม่พอ **ต้องไม่ถูกเสนอ** |
| Scoring | distance-only provider vs balanced provider | balanced ชนะเสมอ (พิสูจน์ 20/100 ceiling) |
| Safety Gate | ทุก check UNKNOWN | cannot assign by default; override ต้องมี reason + audit |
| Idempotency | ส่งซ้ำ 3 ครั้ง | 1 incident, 3 responses เดิม |
| Duplicate | 2 เบอร์เดียวกัน ห่าง 30 ม. ภายใน 5 นาที | 1 incident |
| RLS | org A อ่าน incident org B | 0 rows (ไม่ใช่ error 500) |
| PII projection | `GET /disaster/public/*` | ไม่มีเบอร์/พิกัดแม่นยำ/ชื่อผู้ประสบภัย |
| Regression | 1669 handoff, shuttle dispatch, FairQueue | ผลเดิมทุกค่า |
| Retention | เดินเวลา 91 วัน | PII ถูก anonymize, audit ยังอยู่ |

---

## 14. ไฟล์ที่จะถูกแก้ใน G3 (ระบุชัด)

**สร้างใหม่:** 24 ไฟล์ใน `disaster-response/` + 2 migration

**แก้แบบ additive (5 จุดเท่านั้น):**
| ไฟล์ | การแก้ | ผลกระทบ |
|---|---|---|
| `app.module.ts` | +1 import, +1 บรรทัดใน `imports` | ไม่มี |
| `public-platform/dtos.ts` | +`'DISASTER'` ใน `SERVICE_DOMAINS` | API เดิมยอมรับค่าเพิ่ม ไม่มีของเดิมพัง |
| `public-platform/network-tenant.guards.ts` | +3 consent type | additive object |
| `public-platform/dispatch.service.ts` | +`ARRIVED`,`ABORTED` ใน transition map | ไม่มี caller เดิมส่ง 2 ค่านี้ |
| `public-platform/public-platform.module.ts` | ไม่แก้ — disaster เป็น module แยก | ต้องแชร์ service ผ่าน export (ตรวจใน G3) |

**ห้ามแตะ (จะถูกตรวจใน code review):** `fair-queue.service.ts`, `app.gateway.ts`, `redis-io.adapter.ts`, `credit.service.ts`, `pricing/`, `payments/`, `auth/*`, `common/roles.enum.ts`, `common/rbac.config.ts`, 18 commercial entities

---

## 15. Migration & Rollback (§11 ของ docs/public)

- **Forward:** `migrations-disaster/D001` (6 ตาราง) → `D002` (RLS) → boot-time idempotent guard (pattern hospital)
- **Rollback:** D002 → D001 (DROP TABLE ตามลำดับ FK) ; ไม่มีตารางเดิมถูกแก้ → rollback ปลอดภัย 100%
- **Zero-downtime:** ตารางใหม่ทั้งหมด + kill switch ปิดไว้จนพร้อม → ไม่กระทบ production traffic
- **ไม่ต้อง migrate ข้อมูลเดิม** (ไม่มีข้อมูล disaster อยู่แล้ว)

---

## 16. G3 Checklist (ต้องผ่านก่อนแตะโค้ด)

- [ ] อนุมัติ ADR-D1..D6 (เอกสารนี้)
- [ ] ยืนยัน `disaster-response` ไม่ import commercial service ใด ๆ (ตาม `docs/public/03`)
- [ ] ยืนยัน RLS policy กับข้อมูลจริง (staging)
- [ ] อนุมัติการแก้ 5 จุด additive
- [ ] อนุมัติค่า threshold retention (90/180/730 วัน)
- [ ] ยืนยันผู้รับผิดชอบ Operational SOP (เอกสารนอกโค้ด) — §14

---

**Source Code Changes: NONE**
**Database Changes: NONE**
**Redis Changes: NONE**
**Production Changes: NONE**
