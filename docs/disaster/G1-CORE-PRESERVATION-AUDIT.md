# GOZIPP-DAR-G1-001 — Core Preservation Audit Report

**Gate:** G1 (Read-only Architecture Audit)
**Audit of:** `GOZIPP-DAR-DS-001` R1.0
**Date:** 2026-12-13
**Method:** Read-only inspection of `packages/api/**`, `apps/web-admin/src/lib/**`, `docs/public/**`
**Changes made:** Source code NONE · Database NONE · Redis NONE · Production NONE

---

## 0. BLUF (อ่านบรรทัดนี้ก่อน)

> **GOZIPP มีระบบ "Public Benefit Network" อยู่แล้ว และมันครอบคลุม ~70% ของ DAR R1.0**

`packages/api/public-platform/` เป็น bounded context ที่ลงProduction-ready แล้ว ประกอบด้วย
องค์กร, ผู้ให้บริการ (provider), การตรวจสอบคุณสมบัติ, พื้นที่ปฏิบัติงาน, คำขอบริการ,
การมอบหมายงาน, offer หมดอายุอัตโนมัติ, RLS แยก tenant, audit log, PDPA retention sweeper
และ **ADR-003 Emergency 1669 Handoff** ซึ่งตรงกับ §14 ของ DAR เกือบทั้งหมด

**ผลกระทบต่อแผนงาน:** ถ้าสร้าง Disaster module แบบ standalone ตาม §11.3 (11 ตารางใหม่)
จะได้ระบบซ้ำกับของเดิม 9 ตาราง → ผิดหลัก Core Preservation ของเอกสารเอง และจะเกิดข้อมูล
สองชุดที่ไม่มีวันตรงกัน (ผู้ให้บริการคนเดียวมี 2 โปรไฟล์, องค์กรเดียวมี 2 id)

**ข้อเสนอ:** DAR R1.0 ต้องถูกแก้เป็น **"Disaster Response = bounded context ที่ 5"**
ของ GOZIPP Public Architecture ไม่ใช่ระบบใหม่แยกต่างหาก

---

## 1. ขอบเขตที่ตรวจ

| พื้นที่ | ไฟล์ที่ตรวจ | ผล |
|---|---|---|
| Auth / Identity | `auth/*` (12 ไฟล์), `common/guards.ts`, `common/roles.enum.ts`, `common/role-normalize.ts`, `common/rbac.config.ts`, `public-platform/network-tenant.guards.ts` | 2 stack + 1 network family |
| Redis / Queue | `fair-queue.service.ts`, `redis-io.adapter.ts` | Lua atomic, 2 keys |
| Realtime | `app.gateway.ts`, `public-platform/public-network.gateway.ts` | default namespace + `/network` |
| Notification | `common/push.service.ts`, `sms.service.ts`, `common/outbox.service.ts` | reuse ได้ทั้งหมด |
| PDPA | `common/consent.controller.ts`, `common/consent.ts`, `public-platform/public-scheduled-and-retention.worker.ts` | มี consent ledger + retention |
| Storage | `common/s3.service.ts`, `common/upload.controller.ts` | public + private bucket |
| DB Schema | 18 commercial entities, `public-platform/entities/*` (10), `database/migrations-public/*` (7) | 2 ชุดแยกกันชัดเจน |
| Precedent | `hospital-wheelchair/*` (16 ไฟล์) | โมดูล additive + RLS + PII key |

---

## 2. Bounded Context ที่มีอยู่จริง

อ้างอิง `docs/public/03_DOMAIN_BOUNDARIES.md` (GOZIPP-PUBLIC-R1.0) ซึ่งประกาศไว้แล้ว 4 context:

| # | Context | สถานะ | Disaster แตะได้? |
|---|---|---|---|
| 1 | Commercial Mobility (MOTO/TAXI/Wallet) | **FROZEN** | ❌ ห้าม import service ตรง |
| 2 | Shared Platform Kernel (Identity, Consent, Outbox, Notify) | stable | ✅ ผ่าน interface |
| 3 | GOZIPP Public Network (tenancy, providers, shuttle) | active | ✅ ขยาย |
| 4 | Emergency 1669 Info & Handoff (ADR-003) | active | ✅ ขยาย |
| **5** | **Disaster Response (NEW)** | ยังไม่มี | — |

เอกสาร §11.2 ของ DAR ห้ามแตะ MOTO FairQueue / Redis keys / Trip Lifecycle ไว้ถูกต้อง
แต่ **`docs/public/03` เข้มกว่าอีกขั้น**: ห้าม import `DriverService`, `PassengerService`,
`FairQueueService`, `TaxiMatchingService`, `CreditService` เข้า public context โดยตรง
→ Disaster module ต้องอยู่ใต้กฎเดียวกัน

---

## 3. ตารางตัดสิน: DAR §11.3 → ของจริง

| Logical entity ใน DAR | ของที่มีอยู่แล้ว | การตัดสิน |
|---|---|---|
| `DisasterIncident` | `public_service_requests` (`domain`, `service_type_id`, `urgency`, `status`, `pickup_lat/lng`, `need_description`) | **EXTEND** |
| `AssistanceRequest` | ตารางเดียวกัน (`requester_phone` แยกจากผู้ประสบภัยได้) | **MERGE** |
| `RescueOrganization` | `public_organizations` + `public_organization_members` | **REUSE** |
| `RescueTeam` | `public_providers` (มี lifecycle APPLIED→ACTIVE→SUSPENDED→REVOKED) | **REUSE** |
| `TeamCapability` | `public_provider_verifications` + `public_service_types` | **EXTEND** |
| `TeamAssignment` | `public_service_assignments` (`accepted_at`, `resolved_at`, `status`) | **REUSE** |
| `DisasterArea` | `public_service_areas` (center lat/lng + radius) | **REUSE** |
| `IncidentAuditLog` | `public_audit_logs` + `tenant-rls.service.ts` | **REUSE** |
| `ReliefRequest` | `public_service_requests` (domain ใหม่) | **MERGE** |
| `ShelterLocation` | ไม่มี | **NEW** |
| `DisasterAlert` | ไม่มี | **NEW** |

**สรุป: 11 entity → ใช้ของเดิม 9, สร้างใหม่จริง 2**

---

## 4. ทะเบียน Core ที่ห้ามแตะ (Frozen Register)

รายการนี้คือ "เส้นแดง" ที่ต้องบังคับใช้ใน code review ของ G3 ทุกครั้ง

### 4.1 Redis keys (ห้ามเขียนทับ / ห้ามเปลี่ยน schema)
| Key | ชนิด | ที่มา |
|---|---|---|
| `win:{winId}:queue` | ZSET (ranking) | `fair-queue.service.ts:74,108` |
| `driver:{driverId}:stats` | HASH (`lastTripTime`, `tripsToday`, `rating`, `status`, `currentWin`, `joinedQueueAt`) | `fair-queue.service.ts:84,116,142` |
| prefix `lock:`, `ride:`, `admin:`, `driver:` | pub/sub + lock | ทั่ว `packages/api` |

FairQueue ใช้ Lua script เดียว (`joinQueue`) อ่าน–เขียน 2 keys นี้แบบ atomic
**ห้าม Disaster ใช้ key นามสกุลเดียวกันแม้แต่อ่าน**

### 4.2 Realtime (default namespace = ของ MOTO/TAXI)
- `app.gateway.ts` — namespace `/` (ค่าเริ่มต้น), rooms `user:{id}`, `trip:{id}`, `admin`
- channels: `ride:requested`, `ride:scheduled`, `admin:trip:intervention`, …
- **ห้ามเพิ่ม channel หรือ room ใหม่ลงในไฟล์นี้** — จะกลายเป็น core change ทันที

### 4.3 ตาราง commercial
`trips`, `drivers`, `passengers`, `wallets`, `ledger_entries`, `driver_active_assignments`,
`driver_vehicles`, `driver_documents`, `refresh_tokens`, `passkey_credentials`

### 4.4 Auth contract
- `common/roles.enum.ts` → `enum UserRole` (14 ค่า + 2 deprecated alias)
- `common/rbac.config.ts` → `ROLE_PERMISSIONS: Record<string, string[]>`
- `common/guards.ts` → `AuthGuard` + `RolesGuard` (deny-by-default)
- `common/role-normalize.ts` → alias SUPER/SUPERADMIN/SUPER_ADMIN

**หมายเหตุสำคัญ:** `ROLE_PERMISSIONS` เป็น `Record<string, string[]>` → เพิ่ม role ใหม่
เป็น *data* ที่ additive ได้ แต่ `UserRole` เป็น **TypeScript enum** → เพิ่มค่า = แก้ core
contract ต้องผ่าน Security Review ตาม §11.2

---

## 5. จุดต่อขยายแบบ Additive ที่ปลอดภัย

| ของเดิม | ไฟล์ | Disaster ใช้ทำอะไร |
|---|---|---|
| `OrganizationRegistryService` | `public-platform/organization-registry.service.ts` | §6.1 ลงทะเบียนทีม/สังกัด |
| `ProviderVerificationService` | `provider-verification.service.ts` | §4/§6.1 ตรวจสอบตัวตน+ความสามารถ |
| `ServiceAreaService` | `service-area.service.ts` | §6.1 พื้นที่ปฏิบัติงาน |
| `DispatchService` + `PublicOfferExpiryWorker` | `dispatch.service.ts`, `public-offer-expiry.worker.ts` | §7.2 เสนอ→ตอบรับ/ปฏิเสธ→หมดอายุ |
| `EmergencyHandoffService` (ADR-003) | `emergency-handoff.service.ts` | §14 ส่งต่อ 1669 + audit (มีแล้ว) |
| `PublicNetworkGateway` | `public-network.gateway.ts` | namespace `/network`, rooms `network:org:{id}` |
| `TenantRlsService` | `tenant-rls.service.ts` | §13 RLS `app.current_org_id` / `app.bypass_rls` |
| `PublicAuditService` | `public-audit.service.ts` | §7.3 override log, §13 ข้อ 5 |
| `PublicScheduledAndRetentionWorker` | `public-scheduled-and-retention.worker.ts` | §13 ข้อ 6 retention sweep |
| `PushService` (FCM) | `common/push.service.ts` | §12 push |
| `SmsService` | `sms.service.ts` | §12 SMS สำรอง |
| `OutboxService` | `common/outbox.service.ts` + `outbox-event.entity.ts` | §15 at-least-once delivery |
| Consent ledger | `common/consent.controller.ts`, `consent.ts` | §13 PDPA legal basis |
| `S3Service` private bucket | `common/s3.service.ts` | รูปเหตุที่ละเอียดอ่อน (KYC-grade) |
| `hospital-wheelchair/` | 16 ไฟล์ | **template โครงโมดูลใหม่** (self-contained + RLS + PII key) |

**RLS ของ public tables มีจริง**: migrations `M003`, `M008` (enable remaining RLS),
`M006` (app role) — ไม่ใช่แค่ app-level guard

---

## 6. ความขัดแย้งที่ต้องแก้ใน DAR R1.0 (G2)

| # | ระดับ | ประเด็น |
|---|---|---|
| C1 | **CRITICAL** | §11.3 เสนอ 11 entity ใหม่ ทั้งที่ 9 มีอยู่แล้ว → ต้องเขียนใหม่เป็น "extension spec" ไม่ใช่ "new schema" |
| C2 | **HIGH** | `SERVICE_DOMAINS = ['EMERGENCY','HOSPITAL','RESIDENCE','COMMUNITY','TRANSIT']` ไม่มี `DISASTER` — เพิ่ม 1 ค่าใน `public-platform/dtos.ts` กระทบ validation ของ API เดิมทุกตัว |
| C3 | **HIGH** | `VERIFICATION_TYPES` ไม่มีหมวด "water rescue / boat evacuation / medical" → §6.2 capability ทำไม่ได้ถ้าไม่ขยาย (หรือใช้ตาราง capability ใหม่) |
| C4 | **HIGH** | `public_providers.status` เป็น *administrative lifecycle* (6 สถานะ) แต่ §6.3 ต้องการ *operational availability* (7 สถานะ) → ต้องแยก 2 มิติ ไม่ใช่ยัดรวมกัน |
| C5 | MED | §11.1 ระบุ "Existing GOZIPP Authentication" แต่ระบบมี 3 ตระกูล auth (Nest `AuthGuard`, admin Next routes, `NetworkJwtFamilyGuard`) → Disaster ต้องเลือก **network family** ไม่สร้างที่ 4 |
| C6 | MED | §12 LINE Official Account — ยังไม่มี integration ในโค้ด, ต้องมีข้อตกลง OA + token management ก่อนประกาศว่ามี |
| C7 | MED | §7.4 Safety Gate ต้องการ hazard layer แต่ไม่มีตาราง/แหล่งข้อมูลเลย → gate จะเป็นปุ่มเปล่า (ตรงกับข้อ 3 ใน Design Review) |
| C8 | LOW | §8.1 มี 12 incident status แต่ `public_service_requests.status` มีชุดของตัวเอง → ต้องทำ mapping table ชัดเจน |

---

## 7. Data Model Delta — ของใหม่จริง

| ใหม่ | เหตุผล | ขนาด |
|---|---|---|
| `public_incident_details` (1:1 กับ service_request) | จำนวนผู้ประสบภัย / ผู้สูงอายุ / เด็ก / ผู้พิการ / ผู้ป่วย, ชั้นน้ำท่วม, ผู้แจ้ง ≠ ผู้ประสบภัย | 1 ตาราง |
| `public_provider_capabilities` (1:N) | capability matrix (§6.2) พร้อมวันหมดอายุใบรับรอง | 1 ตาราง |
| `public_provider_availability` หรือ field | operational status 7 สถานะ แยกจาก admin lifecycle | 1 ตาราง/field |
| `public_disaster_alerts` | §10 alerts + source/confidence/expiry (ห้ามปนกับ incident) | 1 ตาราง |
| `public_shelters` / `public_relief_points` | §5.1 ข้อ 5, §9.2 map layers | 1 ตาราง |
| `public_hazard_zones` | §7.4 + §9.2 พร้อม `source_name`, `observed_at`, `confidence` | 1 ตาราง |

**รวมของใหม่จริง: 6 ตาราง** (ไม่ใช่ 11) และทุกตารางตั้งชื่อใต้ `public_` + เข้า RLS ชุดเดียวกับ M008

---

## 8. Redis / Realtime Plan

**ไม่แตะ Redis เลยใน R1.0**
- Hybrid Dispatch §7.1 เป็น *query-based proposal* (คำนวณจาก PostGIS) ไม่ใช่ queue → ไม่ต้องใช้ FairQueue
- Offer/accept timeout ใช้ worker เดิม (`PublicOfferExpiryWorker`) + Redis lock แบบมีอยู่แล้ว (`lockedByPeer`)
- ถ้า Phase 2 ต้อง realtime จริง: namespace `/disaster`, room `disaster:incident:{id}` / `disaster:org:{id}`,
  และถ้าจำเป็นต้องใช้ Redis ต้อง prefix `disaster:` เท่านั้น

---

## 9. Capacity Impact (เครื่อง 2 GB)

- API container limit 448 MB / heap 320 MB (`API_MEM_LIMIT`, `API_NODE_OPTIONS`)
- `public-platform` โหลด worker 2 ตัวอยู่แล้ว (`setInterval` 6 ชม. + retention) — มี `.unref()` แล้ว
- Disaster เพิ่ม worker ไม่เกิน 1 ตัว (offer expiry ใช้ของเดิมต่อ) → **ยอมรับได้**
- Phase 1 ไม่เพิ่ม container; Phase 3 (Command Center map + analytics) ควรขึ้น 4 GB ก่อน

---

## 10. Gate Status & ข้อตัดสินใจที่ต้องได้ก่อน G2

| Gate | สถานะ |
|---|---|
| G0 Design Review | ✅ เอกสารรับแล้ว (มีข้อแก้ 7 ข้อ) |
| **G1 Read-only Audit** | ✅ **รายงานนี้** |
| G2 Detailed Technical Design | ⏸ ต้องได้ D1–D6 ก่อน |
| G3–G6 | ยังไม่อนุมัติ |

### D1–D6 (ต้องตอบก่อนเริ่ม G2)
1. **D1** Disaster = bounded context ที่ 5 ของ GOZIPP Public (แนะนำ) หรือระบบแยกอิสระ?
2. **D2** ใช้ `public_service_requests.domain='DISASTER'` เป็นแกน (แนะนำ) หรือสร้าง `disaster_incidents` แยก?
3. **D3** Capability: ขยาย `VERIFICATION_TYPES` (แตะ shared enum) หรือตาราง `public_provider_capabilities` ใหม่ (แนะนำ)?
4. **D4** RBAC: เพิ่มค่าใน `UserRole` enum (core → G3 + Security Review) หรือใช้ org-scoped role ที่ `OrgRolesGuard` มีอยู่ (แนะนำ)?
5. **D5** แหล่งข้อมูล hazard/flood: ใครเป็นเจ้าของข้อมูล — DDPM / PWA / อบจ. / ข้อมูลภาคสนามจากทีม? (ถ้าไม่มีแหล่ง = Safety Gate ต้องแสดง "ยังไม่ยืนยัน" ตลอด ซึ่งอาจยอมรับได้ใน MVP)
6. **D6** Shelter/Relief point: ใช้ `public_service_areas` + `service_types` แทนตารางใหม่ได้ไหม?

---

## 11. ข้อสรุป

1. DAR R1.0 **ทำได้** แต่ต้องเปลี่ยนจาก "สร้างระบบใหม่" เป็น "ขยาย GOZIPP Public Network"
2. งานจริงเล็กกว่าที่เอกสารประเมินไว้มาก: **6 ตารางใหม่ + 1 โมดูล ตาม pattern `hospital-wheelchair`**
3. ความเสี่ยงสูงสุดไม่ใช่เทคนิค แต่คือ **การสร้างข้อมูลซ้ำ** (C1) — ถ้าไม่แก้ข้อนี้ตั้งแต่ G2 จะแก้ไม่ได้ภายหลัง
4. ไม่มีอะไรในแผนนี้ที่ต้องแตะ MOTO/TAXI/Wallet/Redis/FairQueue — Core Preservation ทำได้จริง

---

**Source Code Changes: NONE**
**Database Changes: NONE**
**Redis Changes: NONE**
**Production Changes: NONE**
