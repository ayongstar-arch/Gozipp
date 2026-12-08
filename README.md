# 🛵 GOZIPP (MyWin) - Community Motorcycle Taxi Platform 2.0

GOZIPP (MyWin) คือแพลตฟอร์มบริหารจัดการและบริการเรียกรถวินมอเตอร์ไซค์ชุมชนระดับประเทศ (Community Motorcycle Taxi Operations Platform) สำหรับประเทศไทย

---

## 📚 เอกสารวิเคราะห์และสเปกระบบ (Documentation Index)

- 📘 [วิเคราะห์โครงสร้าง UX/UI และภาพรวมระบบ (UX/UI Analysis)](file:///C:/Users/acer/.gemini/antigravity/brain/f869d8cc-6af9-443a-8435-935a5ec5843f/ux_ui_workflow_analysis.md)
- 🚗 [ข้อกำหนดระบบฝั่งผู้โดยสาร (Passenger Features Spec)](file:///c:/Users/acer/Videos/Project/Gozipp/PASSENGER_FEATURES_SPEC.md)
- 🛵 [วิเคราะห์ข้อกำหนดระบบฝั่งคนขับ (Driver 2.0 Spec & Workflow)](file:///C:/Users/acer/.gemini/antigravity/brain/f869d8cc-6af9-443a-8435-935a5ec5843f/driver_features_workflow_analysis.md)
- 🏢 [วิเคราะห์ข้อกำหนดระบบผู้ดูแลระบบ (Admin Enterprise Spec & Workflow)](file:///C:/Users/acer/.gemini/antigravity/brain/f869d8cc-6af9-443a-8435-935a5ec5843f/admin_features_workflow_analysis.md)
- 🎯 [วิสัยทัศน์ผลิตภัณฑ์ (Product Vision & Core Rules)](file:///c:/Users/acer/Videos/Project/Gozipp/PRODUCT.md)
- 📝 [สรุปผลการปรับปรุงและการทดสอบ (Walkthrough)](file:///C:/Users/acer/.gemini/antigravity/brain/f869d8cc-6af9-443a-8435-935a5ec5843f/walkthrough.md)

---

## 🛠️ วิธีการรันโครงการ (Running Locally)

**ความต้องการของระบบ:** Node.js v20+

1. ติดตั้ง Dependencies:
   ```bash
   npm install
   ```
2. รันแอปพลิเคชัน:
   ```bash
   npm run dev
   ```
3. ตรวจสอบประเภทโค้ด (Type Check):
   ```bash
   npx tsc --noEmit
   ```

---

## 🪟 การ Build บน Windows (Building on Windows)

1. ปิด Turbopack และใช้ Webpack สำหรับ Next.js apps (`@gozipp/admin` และ `@gozipp/passenger`) เพื่อหลีกเลี่ยงปัญหาบน Windows:
   ```powershell
   $env:NEXT_TURBOPACK='0'
   npm run build -w @gozipp/admin -- --webpack
   npm run build -w @gozipp/passenger
   npm run build -w @gozipp/api
   ```
2. ทั้ง `@gozipp/admin` และ `@gozipp/passenger` ตั้งค่า `distDir: '.nxt'` ใน `next.config.js` เพื่อลดปัญหาสิทธิ์ไฟล์ (`EPERM`) บน Windows
   - หากพบ `EPERM: operation not permitted, mkdir ...\.nxt\types\app\api` ให้สร้างโฟลเดอร์ย่อยล่วงหน้าหรือรันคำสั่ง build ซ้ำอีกครั้ง
3. ตรวจสอบตัวแปรสภาพแวดล้อม:
   - Production: `apps/web-admin/.env.production` และ `apps/web-passenger/.env.production` ชี้ไปที่ `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_SOCKET_URL`, `NEST_API_URL`
   - หากใช้ฟีเจอร์ที่เชื่อมต่อ Supabase โดยตรงใน Admin สามารถตั้งค่า `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, และ `JWT_SECRET` ใน `.env.production` ได้

---

## 🗺️ ฟีเจอร์พื้นที่ให้บริการนำร่อง (Service Zones Feature)

- **Admin Dashboard (`ServiceZonesManager.tsx`):**
  - สลับโหมดการเปิดให้บริการระหว่าง `ALL_THAILAND` (เปิดทั่วประเทศ) และ `RESTRICTED_ZONES` (จำกัดเฉพาะโซนนำร่อง เช่น สมุทรปราการ)
  - เพิ่ม/แก้ไข/ลบโซนพื้นที่ พร้อมกำหนดพิกัด (`centerLat`, `centerLng`), รัศมี (`radiusKm`), และเปิด/ปิดบริการแยกประเภท (`isActive`, `allowMoto`, `allowTaxi`)
  - ดูจุดความต้องการใช้งานนอกโซน (Out-of-Zone Hotspots) เพื่อวางแผนขยายพื้นที่
- **Backend API (`@gozipp/api` — `ServiceZoneService`):**
  - Admin endpoints: `GET /api/v1/admin/zones`, `POST /api/v1/admin/zones`, `POST /api/v1/admin/zones/mode`, `POST /api/v1/admin/zones/:id/toggle`, `DELETE /api/v1/admin/zones/:id`
  - Passenger endpoint: `GET /api/v1/passenger/service-availability?lat=...&lng=...&serviceType=...`
  - รัน Unit Tests: `npm run test:service-zones -w @gozipp/api`
- **Passenger App (`HomeView.tsx`):**
  - ตรวจสอบพื้นที่ให้บริการอัตโนมัติเมื่อเลือกจุดรับและประเภทรถ พร้อมแสดงแบนเนอร์แจ้งเตือนหากอยู่นอกเขตนำร่อง

---

## 🏛️ ศูนย์บัญชาการ GOZIPP Control Center v4.0 (World-Class Admin Suite)

ระบบ Admin ได้รับการพัฒนาครบสมบูรณ์ทั้ง 6 เฟส เพื่อบริหารจัดการแพลตฟอร์มแบบ Real-Time ครบวงจรภายใต้โมเดล **GP 0% (คนขับทั้งวินมอเตอร์ไซค์และรถแท็กซี่รับค่าโดยสารเต็ม 100%)**:

1. **Single Source of Truth (`StationService` & `FareEstimationService`):**
   - จัดการจุดตั้งวิน Geofence, รหัสเชิญคนขับ (`Invite Codes`), โครงสร้างราคา GP 0% (`motoFeePoints`, `taxiFeePoints`, เรทมาตรฐาน ขบ.) และการตั้งค่าแท็กซี่บน PostgreSQL + Redis พร้อมระบบลัดคิวขึ้นอันดับ `#1` ที่ถูกต้อง
2. **Real-Time War Room & Polygon Zones (`AppGateway` & `ServiceZoneService`):**
   - แจ้งเตือนสัญญาณฉุกเฉิน SOS พร้อมเสียงไซเรนสดทุกหน้า, สั่งยกเลิกทริป (พร้อมคืนแต้มอัตโนมัติ) / บังคับจบงาน / จ่ายงานตรง (`Manual Dispatch`), และรองรับการวาดเขตพื้นที่แบบวงกลม (`CIRCLE`) และหลายเหลี่ยม (`POLYGON`) พร้อมเวลาทำการรายโซน
3. **Unified Double-Entry Ledger, Top-ups & Refunds (`CreditService`):**
   - บัญชีแยกประเภทตรงกัน 100% ระหว่างกระเป๋าผู้โดยสารและธุรกรรม, หน้าตรวจสอบอนุมัติรายการเติมเงิน, ระบบคืนแต้มป้องกันการกดซ้ำ (`Idempotent Refund`), ระบบกระทบยอดอัตโนมัติ (`Reconcile`), และการปิดงบรายวันพร้อมคำนวณ VAT 7%
4. **Persistent Campaigns & Broadcast CMS (`PromotionService` & `BroadcastService`):**
   - สร้างรหัสคูปองส่วนลดและแคมเปญเติมแต้มลง PostgreSQL พร้อมเพดานงบประมาณ (`maxBudgetPoints` ตัดจบอัตโนมัติเมื่องบเต็ม) และส่งประกาศแจ้งเตือนสดแยกกลุ่มเป้าหมาย/จังหวัด
5. **CS Helpdesk, Trip+Chat Replay & Auto-DLT Compliance (`SupportGovernanceService`):**
   - ระบบตั๋วงานช่วยเหลือลูกค้า SLA, เครื่องมือย้อนรอยไทม์ไลน์ทริปพร้อมตรวจบันทึกแชทภายใต้ PDPA Audit Log, การระงับบัญชีผู้โดยสาร, ระบบล็อกรถที่ภาษี/พ.ร.บ. หมดอายุอัตโนมัติ และตรวจจับ GPS Spoofing
6. **Enterprise Staff CRUD, 11-Role RBAC & Jurisdiction Scoping (`AdminAuthService`):**
   - จัดการบัญชีพนักงาน Admin (บังคับ TOTP 2FA + Argon2id), ซิงค์สิทธิ์ครบทั้ง 11 บทบาท และจำกัดขอบเขตรับผิดชอบรายจังหวัด (`REGIONAL_ADMIN`) หรือรายสถานีวิน (`WIN_LEADER`)
   - รันชุดทดสอบอัตโนมัติครบทั้ง 6 เฟส: `npm run test:admin-ops -w @gozipp/api`


