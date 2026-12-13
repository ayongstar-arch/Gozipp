# GOZIPP Community Disaster Response Network
## Disaster Assistance Design Specification R1.0

**Document ID:** GOZIPP-DAR-DS-001
**Version:** R1.0
**Status:** Proposed – Design Specification
**Initial Disaster Scope:** Flood Response
**Dispatch Model:** Hybrid Dispatch (System-assisted + Human-controlled)
**Platform:** GOZIPP Existing Platform
**Development Policy:** Core Preservation / Additive Architecture Only

---

# 1. Executive Summary

GOZIPP Community Disaster Response Network เป็นระบบดิจิทัลสำหรับรับแจ้งเหตุ ขอความช่วยเหลือ และประสานงานทีมช่วยเหลือในสถานการณ์ภัยพิบัติ โดยเริ่มต้นจากกรณีน้ำท่วม

โครงการมีเป้าหมายเพื่อเชื่อมโยงประชาชน ผู้ประสบภัย อาสาสมัคร ทีมกู้ภัย โรงพยาบาล และหน่วยงานชุมชน ผ่านแพลตฟอร์ม GOZIPP ที่มีอยู่แล้ว

ประชาชนที่เคยสมัครใช้งาน GOZIPP ในฐานะ Passenger สามารถใช้บัญชีเดิมเพื่อแจ้งเหตุและขอความช่วยเหลือได้ โดยไม่ต้องสร้างบัญชีใหม่

ส่วนผู้ให้ความช่วยเหลือจะใช้บัญชี Driver หรือบัญชีเจ้าหน้าที่ที่ได้รับการตรวจสอบและอนุมัติให้ปฏิบัติงานตามประเภทความสามารถ

ระบบจะใช้ Hybrid Dispatch โดย AI หรือระบบอัตโนมัติช่วยค้นหาและเสนอทีมที่เหมาะสม ขณะที่เจ้าหน้าที่ประสานงานเป็นผู้ตรวจสอบและยืนยันการมอบหมายงาน

**Vision**

สร้างเครือข่ายความช่วยเหลือภัยพิบัติที่ประชาชนเข้าถึงได้ง่าย เชื่อมโยงทรัพยากรในชุมชน และสามารถประสานงานช่วยเหลือได้อย่างเป็นระบบ โปร่งใส และตรวจสอบย้อนหลังได้

# 2. Strategic Objectives

1. ให้ประชาชนสามารถแจ้งเหตุและขอความช่วยเหลือผ่านบัญชี GOZIPP เดิม
2. ลดระยะเวลาในการรับแจ้งเหตุ ตรวจสอบ และมอบหมายทีมช่วยเหลือ
3. เชื่อมโยงอาสาสมัคร ทีมกู้ภัย และองค์กรในพื้นที่
4. สนับสนุนการจัดส่งอาหาร น้ำดื่ม และสิ่งของจำเป็น
5. สนับสนุนการอพยพผู้ประสบภัยโดยทีมที่มีความสามารถเหมาะสม
6. สร้างข้อมูลกลางเพื่อบริหารสถานการณ์และประเมินผลการช่วยเหลือ
7. สร้างต้นแบบ Community Disaster Response Network ที่สามารถขยายไปยังภัยพิบัติประเภทอื่นได้

# 3. Scope of Project

## 3.1 Initial Scope: Flood Response

ขอบเขตเริ่มต้นครอบคลุมการช่วยเหลือในสถานการณ์น้ำท่วม ได้แก่

- ประชาชนติดค้างภายในบ้านหรือพื้นที่น้ำท่วม
- ผู้สูงอายุ ผู้พิการ และผู้ป่วยที่ต้องการความช่วยเหลือ
- การขนส่งอาหาร น้ำดื่ม และสิ่งของจำเป็น
- การประสานงานอพยพไปยังพื้นที่ปลอดภัย
- การแจ้งเตือนจุดน้ำท่วมและเส้นทางที่ไม่สามารถเดินทางได้
- การจัดการทีมอาสาสมัครและทีมกู้ภัย
- การติดตามสถานะคำขอและผลการช่วยเหลือ

## 3.2 Out of Scope – R1.0

ยังไม่รวมถึง

- การทำหน้าที่แทนหน่วยงานกู้ชีพหรือหน่วยกู้ภัยภาครัฐ
- การรับรองความปลอดภัยของพื้นที่หรือเส้นทางโดยอัตโนมัติ
- การรับประกันเวลาถึงจุดเกิดเหตุ
- การส่งอาสาสมัครทั่วไปเข้าไปในพื้นที่อันตราย
- การวินิจฉัยหรือรักษาทางการแพทย์
- การจัดการภัยพิบัติทุกประเภทในเวอร์ชันแรก
- การสร้างระบบ Wallet หรือระบบเก็บเงินใหม่
- การเปลี่ยนแปลงนโยบายธุรกิจ MOTO / TAXI เดิม

# 4. User Roles & Access Control

ระบบต้องแยกบทบาทและสิทธิ์อย่างชัดเจน

| Role | Responsibility |
|---|---|
| Passenger | แจ้งเหตุและขอความช่วยเหลือ |
| General Volunteer | ช่วยงานทั่วไปในพื้นที่ปลอดภัย |
| Relief Transport Driver | ขนส่งอาหาร น้ำ และสิ่งของ |
| Evacuation Team | สนับสนุนการอพยพตามคุณสมบัติและการฝึก |
| Verified Rescue Team | ปฏิบัติงานกู้ภัยตามคุณสมบัติและการรับรอง |
| Medical Support | สนับสนุนโดยบุคลากรที่มีคุณสมบัติตามวิชาชีพ |
| Dispatcher | ตรวจสอบเหตุและมอบหมายทีม |
| Disaster Admin | ดูแลเหตุการณ์ ทีม และพื้นที่ปฏิบัติงาน |
| Organization Admin | บริหารทีมของหน่วยงานตนเอง |
| Super Admin | บริหารสิทธิ์และนโยบายระดับแพลตฟอร์ม |

**หลักการสำคัญ**

- Driver ทั่วไปไม่มีสิทธิ์เป็น Rescue Team โดยอัตโนมัติ
- ทีมช่วยเหลือต้องผ่านการตรวจสอบตัวตนและความสามารถก่อนเปิดใช้งาน
- การอนุมัติสิทธิ์ต้องมีผู้รับผิดชอบและหลักฐานประกอบ
- ผู้ใช้หนึ่งบัญชีสามารถมีหลายบทบาทได้ตามสิทธิ์ที่ได้รับ
- จำกัดการเข้าถึงข้อมูลผู้ประสบภัยตามหน้าที่

# 5. Passenger Experience – Request Assistance

ผู้ใช้สามารถเข้าถึงเมนู Disaster Assistance จาก GOZIPP เดิม

## 5.1 Main Menu

เมนูหลักประกอบด้วย

1. ขอความช่วยเหลือ
2. แจ้งจุดน้ำท่วม
3. แจ้งข่าวและสถานการณ์
4. ติดตามคำขอของฉัน
5. จุดพักพิงและจุดรับสิ่งของ
6. ติดต่อศูนย์ประสานงาน

## 5.2 Assistance Request Categories

| Category | Description |
|---|---|
| Emergency Evacuation | ต้องการความช่วยเหลือในการอพยพ |
| Trapped Person | บุคคลติดค้างในพื้นที่น้ำท่วม |
| Elderly / Disability | ผู้สูงอายุหรือผู้พิการต้องการความช่วยเหลือ |
| Medical Transport | ต้องการประสานการเคลื่อนย้ายผู้ป่วย |
| Food & Water | ต้องการอาหารและน้ำดื่ม |
| Relief Supplies | ต้องการสิ่งของจำเป็น |
| Flood Information | แจ้งจุดน้ำท่วมและสภาพเส้นทาง |

## 5.3 Request Information

ข้อมูลที่ควรใช้ประกอบคำขอ

- Request ID
- ชื่อผู้แจ้งและช่องทางติดต่อ
- ตำแหน่ง GPS
- ที่อยู่หรือคำอธิบายตำแหน่ง
- ประเภทความช่วยเหลือ
- จำนวนผู้ประสบภัย
- จำนวนผู้สูงอายุ เด็ก ผู้พิการ หรือผู้ป่วย หากเกี่ยวข้อง
- ระดับความเร่งด่วนที่ผู้แจ้งระบุ
- รายละเอียดเหตุการณ์
- รูปภาพหรือเอกสารประกอบ (ถ้ามี)
- เวลาที่แจ้งเหตุ

ระบบต้องรองรับการแจ้งเหตุแทนบุคคลอื่น และต้องแยกผู้แจ้งออกจากผู้ประสบภัย

ไม่ควรบังคับให้ผู้ประสบภัยกรอกข้อมูลที่ไม่จำเป็นก่อนส่งคำขอ โดยเฉพาะในสถานการณ์ฉุกเฉิน

# 6. Rescue & Volunteer Management

## 6.1 Team Registration

ทีมช่วยเหลือสามารถลงทะเบียนผ่านองค์กรหรือผู้ดูแลระบบ

ข้อมูลประกอบด้วย

- Team ID
- ชื่อทีม
- สังกัดองค์กร
- ผู้รับผิดชอบทีม
- รายชื่อสมาชิก
- ช่องทางติดต่อ
- พื้นที่ปฏิบัติงาน
- ประเภทความสามารถ
- ยานพาหนะและอุปกรณ์
- สถานะการตรวจสอบ
- วันหมดอายุของเอกสารรับรอง (ถ้ามี)

## 6.2 Capability Classification

ระบบต้องจัดประเภทความสามารถเพื่อป้องกันการมอบหมายงานที่ไม่เหมาะสม

| Capability | Example |
|---|---|
| General Support | ช่วยงานทั่วไปและประสานงาน |
| Relief Delivery | ขนส่งอาหารและสิ่งของ |
| Ground Transport | ขนส่งในเส้นทางที่ปลอดภัย |
| Boat Evacuation | อพยพทางเรือโดยทีมที่ผ่านการฝึก |
| Water Rescue | งานกู้ภัยทางน้ำโดยทีมที่มีคุณสมบัติเฉพาะ |
| Medical Support | สนับสนุนทางการแพทย์โดยผู้มีคุณสมบัติ |

การจัดประเภทเป็นเพียงข้อมูลความสามารถ ไม่ใช่การรับรองทางวิชาชีพหรือการอนุญาตให้ทำงานแทนหน่วยงานที่มีอำนาจ

## 6.3 Team Status

- Offline
- Available
- Assigned
- On Mission
- Temporarily Unavailable
- Completed
- Suspended

ทีมสามารถปฏิเสธงานได้หากไม่ปลอดภัยหรือไม่ตรงกับความสามารถ

# 7. Hybrid Dispatch Engine

ระบบ Dispatch เป็นหัวใจสำคัญของ GOZIPP Disaster Assistance

## 7.1 Dispatch Principle

ใช้แนวทาง System-assisted + Human-controlled

ระบบช่วยเสนอทีมโดยพิจารณาจาก

1. ระยะทางและตำแหน่งทีม
2. ความสามารถของทีม
3. ประเภทความช่วยเหลือ
4. พื้นที่ปฏิบัติงาน
5. สถานะความพร้อม
6. ความปลอดภัยของเส้นทาง
7. ข้อจำกัดของยานพาหนะและอุปกรณ์
8. การประเมินความเสี่ยงของภารกิจ

**ห้ามใช้ระยะทางใกล้ที่สุดเป็นเกณฑ์เดียวในการเลือกทีม**

## 7.2 Dispatch Workflow

1. Passenger ส่งคำขอ
2. ระบบสร้าง Incident / Assistance Request
3. ระบบตรวจสอบข้อมูลและพิกัด
4. ระบบจัดประเภทเหตุเบื้องต้น
5. Dispatcher ตรวจสอบความเร่งด่วน
6. ระบบค้นหาและเสนอทีมที่เหมาะสม
7. Dispatcher ยืนยันการมอบหมาย
8. ทีมตอบรับหรือปฏิเสธ
9. Dispatcher มอบหมายทีมอื่นหากจำเป็น
10. ทีมปฏิบัติงานและรายงานสถานะ
11. Dispatcher ตรวจสอบผลการช่วยเหลือ
12. ปิดภารกิจและบันทึกข้อมูล

## 7.3 Dispatch Override

Dispatcher ต้องสามารถ

- เลือกทีมอื่นนอกเหนือจากข้อเสนอของระบบ
- เปลี่ยนทีมที่ได้รับมอบหมาย
- ยกเลิกการมอบหมาย
- ระงับภารกิจเมื่อเกิดความเสี่ยง
- ส่งต่อหน่วยงานที่รับผิดชอบ

ทุกการ Override ต้องบันทึกผู้ดำเนินการ เวลา และเหตุผล

## 7.4 Safety Gate

ก่อนมอบหมายงาน ต้องตรวจสอบ

- ทีมมีคุณสมบัติเหมาะสมหรือไม่
- มีอุปกรณ์เพียงพอหรือไม่
- พื้นที่มีความเสี่ยงเกินขีดความสามารถหรือไม่
- เส้นทางเข้าถึงได้จริงหรือไม่
- มีหน่วยงานรับผิดชอบในพื้นที่หรือไม่

หากไม่มีข้อมูลความปลอดภัยที่เชื่อถือได้ ระบบต้องแสดงว่า "ยังไม่ยืนยันความปลอดภัย" และส่งให้ Dispatcher ตรวจสอบ ห้ามถือว่าเส้นทางปลอดภัยเพียงเพราะแผนที่สามารถคำนวณเส้นทางได้

# 8. Incident Lifecycle & Status Management

แยกสถานะ Incident ออกจากสถานะ Team และสถานะ Assignment

## 8.1 Incident Status

- Submitted
- Received
- Under Verification
- Prioritized
- Awaiting Assignment
- Assigned
- In Progress
- Assistance Delivered
- Resolved
- Referred to Authority
- Cancelled
- Unable to Complete

## 8.2 Assignment Status

- Proposed
- Offered
- Accepted
- Rejected
- En Route
- Arrived
- Working
- Completed
- Aborted

## 8.3 Priority Classification

| Priority | Meaning | Handling |
|---|---|---|
| P1 – Critical | มีความเสี่ยงต่อชีวิตทันที | แจ้ง Dispatcher และส่งต่อหน่วยฉุกเฉินทันที |
| P2 – High | ต้องการอพยพหรือช่วยเหลือเร่งด่วน | จัดลำดับสูง |
| P3 – Normal | ต้องการสิ่งของหรือความช่วยเหลือทั่วไป | จัดตามทรัพยากรและคิว |
| P4 – Information | แจ้งสถานการณ์หรือข้อมูลพื้นที่ | ตรวจสอบก่อนเผยแพร่ |

Priority เป็นเครื่องมือจัดการคำขอ ไม่ใช่การวินิจฉัยระดับความรุนแรงทางการแพทย์

# 9. Disaster Command Center

หน้าจอ Admin สำหรับบริหารสถานการณ์

## 9.1 Dashboard

ข้อมูลสำคัญที่ต้องแสดง

- จำนวน Incident ทั้งหมด
- คำขอใหม่
- คำขอที่รอตรวจสอบ
- คำขอที่ยังไม่มีทีม
- ภารกิจที่กำลังดำเนินการ
- ภารกิจที่เสร็จสิ้น
- จำนวนทีมที่พร้อมใช้งาน
- จำนวนทีมที่กำลังปฏิบัติงาน
- พื้นที่ที่มีคำขอหนาแน่น
- พื้นที่ที่ต้องการความช่วยเหลือเร่งด่วน

## 9.2 Interactive Map

แผนที่ควรแสดง Layer ดังนี้

- Incident Locations
- Rescue Team Locations
- Flood-Affected Areas
- Confirmed Safe Shelters
- Relief Distribution Points
- Restricted / Hazard Zones
- Roads and Routes

ข้อมูลพื้นที่ปลอดภัยและพื้นที่เสี่ยงต้องมีแหล่งที่มา เวลาอัปเดต และระดับความน่าเชื่อถือ

## 9.3 Dispatcher Console

เจ้าหน้าที่สามารถ

- เปิดดูรายละเอียด Incident
- ตรวจสอบผู้แจ้งและตำแหน่ง
- ดูทีมที่ระบบเสนอ
- เลือกทีม
- ยืนยันการมอบหมาย
- ติดต่อทีมและผู้แจ้ง
- เปลี่ยนสถานะ
- ส่งต่อหน่วยงาน
- ปิด Incident
- ดูประวัติการดำเนินการ

# 10. Disaster News & Community Alerts

ระบบข่าวสารต้องแยกจากคำขอความช่วยเหลือ

## 10.1 Alert Categories

- Flood Warning
- Evacuation Notice
- Road Closure
- Shelter Information
- Relief Distribution
- Community Announcement
- Situation Update

## 10.2 Alert Governance

ข่าวสารต้องมี

- แหล่งที่มา
- ผู้เผยแพร่
- วันและเวลา
- พื้นที่ที่เกี่ยวข้อง
- ระดับความน่าเชื่อถือ
- วันหมดอายุหรือเวลาทบทวนข้อมูล

ห้ามเผยแพร่ข่าวเตือนภัยที่ยังไม่ได้ตรวจสอบโดยแสดงเสมือนเป็นประกาศจากหน่วยงานรัฐ

# 11. System Architecture – Core Preservation

## 11.1 Architectural Principle

ใช้ Modular Additive Architecture

GOZIPP Existing Core ยังคงเป็นระบบหลัก โดย Disaster Assistance เป็นโมดูลแยกที่เชื่อมต่อผ่าน Interface/API ที่ผ่านการตรวจสอบแล้ว

องค์ประกอบเชิงแนวคิด

1. Existing GOZIPP Authentication
2. Existing Passenger / Driver Identity
3. Disaster Assistance Module
4. Incident Management
5. Team & Capability Management
6. Hybrid Dispatch
7. Disaster Command Center
8. Notification Integration
9. Audit & Reporting

## 11.2 Core Preservation Rules

ข้อกำหนดที่ห้ามละเมิด

- ห้ามแก้ไข GOZIPP Core โดยไม่มีการอนุมัติ
- ห้ามเปลี่ยน MOTO FairQueue
- ห้ามเปลี่ยน Redis keys เดิม
- ห้ามเปลี่ยน Trip Lifecycle เดิม
- ห้ามเปลี่ยน Pricing / Points / Commission Policy เดิม
- ห้ามเปลี่ยน Authentication เดิมโดยไม่ผ่าน Security Review
- ห้ามสร้างระบบสมาชิกซ้ำ
- ห้ามสร้างระบบ GPS หรือ Notification ซ้ำโดยไม่จำเป็น
- ห้ามเปลี่ยนแปลงข้อมูล Production
- ห้ามทำ Database Migration ในระยะ Design

## 11.3 Proposed Data Boundaries

แนวคิดการแยกข้อมูลสำหรับการออกแบบในอนาคต

- DisasterIncident
- AssistanceRequest
- RescueOrganization
- RescueTeam
- TeamCapability
- TeamAssignment
- DisasterArea
- ShelterLocation
- ReliefRequest
- DisasterAlert
- IncidentAuditLog

รายการข้างต้นเป็น Logical Data Model เท่านั้น ไม่ใช่คำสั่งสร้างตารางจริง

การกำหนดชื่อ ตาราง ความสัมพันธ์ Index และ Migration ต้องทำหลังจากตรวจสอบ Schema ปัจจุบันและได้รับอนุมัติแยกต่างหาก

## 11.4 Redis & Real-Time

หากต้องใช้ Real-time Dispatch ในอนาคต ต้องแยก Namespace ของ Disaster Assistance ออกจาก MOTO และระบบเดิมทั้งหมด

ข้อกำหนดคือ

- ห้ามเขียนทับ Redis keys เดิม
- ห้ามใช้ FairQueue ของ MOTO แทน Disaster Dispatch โดยตรง
- ต้องกำหนด idempotency และ concurrency controls
- ต้องมีการจัดการเหตุการณ์ซ้ำและการเชื่อมต่อหลุด
- ต้องตรวจสอบความถูกต้องของสถานะก่อนปิดภารกิจ

การกำหนด Key และ Event Schema จริงต้องรอ Architecture Audit

# 12. Notification & Communication

ช่องทางแจ้งเตือนที่เสนอ

- GOZIPP App Push Notification
- In-App Notification
- LINE Official Account / LINE Messaging Integration (หากผ่านการตรวจสอบสิทธิ์และเงื่อนไข)
- SMS สำหรับกรณีที่จำเป็น
- โทรศัพท์โดยเจ้าหน้าที่
- วิทยุสื่อสารเป็นช่องทางสำรองของทีมภาคสนาม

ต้องรองรับกรณีผู้ประสบภัยไม่มีอินเทอร์เน็ตหรือโทรศัพท์แบตเตอรี่ต่ำ โดยไม่พึ่งแอปเป็นช่องทางเดียว

# 13. Security, Privacy & Governance

ข้อมูลภัยพิบัติบางประเภทมีความอ่อนไหวสูง โดยเฉพาะตำแหน่งของผู้ประสบภัย ข้อมูลสุขภาพ และข้อมูลผู้เยาว์

ข้อกำหนด

1. เก็บข้อมูลเท่าที่จำเป็น
2. จำกัดสิทธิ์ตามหน้าที่
3. ปกป้องพิกัดและข้อมูลติดต่อ
4. ไม่เผยแพร่ตำแหน่งผู้ประสบภัยสู่สาธารณะโดยอัตโนมัติ
5. บันทึก Audit Log ของการเปิดดู แก้ไข และส่งต่อข้อมูลสำคัญ
6. กำหนดระยะเวลาเก็บข้อมูล
7. มีนโยบายการลบและการเปิดเผยข้อมูล
8. มีขั้นตอนจัดการเหตุข้อมูลรั่วไหล
9. แยกข้อมูลที่ประชาชนเห็นออกจากข้อมูลภายใน Command Center
10. จัดทำ Privacy Notice และตรวจสอบฐานกฎหมายการประมวลผลข้อมูลตาม PDPA

# 14. Operational Safety

GOZIPP เป็นระบบประสานงาน ไม่ใช่หน่วยกู้ภัย

ต้องมีหลักปฏิบัติดังนี้

- กรณีอันตรายถึงชีวิต ต้องแจ้งหน่วยฉุกเฉินโดยตรง
- ในประเทศไทย ให้แสดงช่องทาง 1669 สำหรับเหตุฉุกเฉินทางการแพทย์ และช่องทางหน่วยงานที่เกี่ยวข้องตามประเภทเหตุ
- ไม่แสดงข้อความว่ามีทีมกำลังไปช่วยจนกว่าทีมจะตอบรับ
- ไม่รับประกันเวลาถึงที่เกิดเหตุ
- ไม่ส่งทีมที่ไม่มีคุณสมบัติไปยังพื้นที่อันตราย
- ทีมมีสิทธิปฏิเสธภารกิจที่ไม่ปลอดภัย
- มีขั้นตอนหยุดภารกิจและส่งต่อหน่วยงาน
- ต้องมีผู้รับผิดชอบการปฏิบัติงานในแต่ละเหตุการณ์

# 15. Performance & Reliability Requirements

เป้าหมายเบื้องต้นสำหรับการออกแบบและทดสอบ

| Area | Proposed Requirement |
|---|---|
| Request Submission | ป้องกันการส่งคำขอซ้ำ |
| Dispatch | แสดงผลข้อเสนอทีมอย่างชัดเจน |
| Real-time Status | มีการตรวจสอบสถานะและเวลาอัปเดต |
| Audit | ทุกการเปลี่ยนสถานะสำคัญตรวจสอบย้อนหลังได้ |
| Reliability | รองรับการเชื่อมต่อหลุดและการส่งซ้ำ |
| Security | Role-based access control |
| Availability | มีช่องทางประสานงานสำรองเมื่อระบบขัดข้อง |
| Scalability | รองรับการเพิ่มพื้นที่และองค์กรในอนาคต |

ตัวเลข SLA, Throughput, Concurrent Users และ Recovery Time Objective ต้องกำหนดหลังจากประเมินโครงสร้างพื้นฐานจริงและทดสอบภาระงาน

# 16. KPI & Success Measurement

## 16.1 Operational KPI

- จำนวน Incident ที่ได้รับ
- จำนวน Incident ที่ตรวจสอบแล้ว
- จำนวนคำขอที่ได้รับการมอบหมาย
- อัตราทีมตอบรับงาน
- เวลาเฉลี่ยตั้งแต่รับแจ้งถึงตรวจสอบ
- เวลาเฉลี่ยตั้งแต่ตรวจสอบถึงมอบหมาย
- อัตราภารกิจสำเร็จ
- จำนวนภารกิจที่ต้องส่งต่อหน่วยงาน
- จำนวนภารกิจที่ยกเลิกเนื่องจากความเสี่ยง

## 16.2 Social Impact KPI

- จำนวนประชาชนที่ได้รับความช่วยเหลือ
- จำนวนผู้สูงอายุและผู้เปราะบางที่ได้รับความช่วยเหลือ
- จำนวนครัวเรือนที่ได้รับสิ่งของจำเป็น
- จำนวนอาสาสมัครที่ผ่านการตรวจสอบ
- จำนวนองค์กรที่เข้าร่วม
- ความพึงพอใจของผู้ได้รับความช่วยเหลือ

ห้ามใช้จำนวนคำขอที่ปิดแล้วเป็นหลักฐานว่าช่วยเหลือสำเร็จทั้งหมด ต้องมีหลักฐานยืนยันผลลัพธ์ตามประเภทภารกิจ

# 17. Implementation Roadmap

## Phase 0 – Architecture & Governance Audit

- ตรวจสอบ GOZIPP Core
- ตรวจสอบ Passenger / Driver / Admin
- ตรวจสอบ GPS และ Notification
- ตรวจสอบ API และระบบ Authentication
- ตรวจสอบ Database Schema
- ตรวจสอบ Redis และ FairQueue
- ตรวจสอบสิทธิ์และข้อจำกัดของระบบปัจจุบัน

Deliverable: Core Preservation Audit Report

## Phase 1 – Flood Assistance MVP

- Passenger แจ้งเหตุ
- Incident Management
- Admin Verification
- Team Registration
- Team Assignment
- Hybrid Dispatch
- Basic Notification
- Assistance Status Tracking
- Audit Log

Deliverable: Flood Assistance MVP Specification and Test Plan

## Phase 2 – Rescue Network

- Organization Management
- Verified Rescue Team
- Team Capability
- Equipment Management
- Multi-team Coordination
- Advanced Map
- Operational Reports

Deliverable: Community Rescue Network

## Phase 3 – Disaster Command Center

- Multi-area Operations
- Disaster Alerts
- Flood Situation Dashboard
- Shelter and Relief Management
- Cross-organization Coordination
- Advanced Analytics

Deliverable: GOZIPP Disaster Command Center

## Phase 4 – Multi-disaster Expansion

หลังจาก Flood Response ผ่านการทดสอบและประเมินผลแล้ว จึงพิจารณาขยายไปยัง

- พายุและวาตภัย
- ไฟไหม้
- ดินถล่ม
- ภัยแล้ง
- เหตุฉุกเฉินในชุมชน

แต่ละประเภทต้องมี Risk Assessment และ Operational SOP ของตนเอง

# 18. Acceptance Criteria – R1.0

เอกสารออกแบบจะถือว่าครบถ้วนเมื่อผ่านเงื่อนไขต่อไปนี้

1. กำหนดขอบเขต Flood Response ชัดเจน
2. กำหนด Passenger / Volunteer / Rescue Team / Dispatcher Roles
3. ออกแบบ Assistance Request Workflow
4. ออกแบบ Hybrid Dispatch Workflow
5. แยก Incident, Assignment และ Team Status
6. กำหนด Safety Gate และ Escalation
7. ออกแบบ Disaster Command Center
8. กำหนด Security และ PDPA Controls
9. กำหนด Core Preservation Rules
10. จัดทำ Logical Data Model โดยไม่แก้ Database
11. จัดทำ Implementation Roadmap
12. จัดทำ Test Plan และ KPI

# 19. Change Control & Authorization

สถานะของเอกสารนี้คือ Proposed Design Specification

**การอนุมัติเอกสาร R1.0 ไม่ถือเป็นการอนุมัติให้ดำเนินการแก้ไขระบบจริง**

การดำเนินงานต่อไปต้องแบ่งการอนุมัติเป็นแต่ละ Gate

| Gate | Activity | Authorization |
|---|---|---|
| G0 | Design Review | อนุมัติเอกสาร |
| G1 | Read-only Architecture Audit | อนุมัติให้ตรวจสอบเท่านั้น |
| G2 | Detailed Technical Design | อนุมัติแบบเทคนิค |
| G3 | Source Code Development | ต้องได้รับอนุมัติแก้ไข Source Code |
| G4 | Database / Redis Changes | ต้องได้รับอนุมัติแยกต่างหาก |
| G5 | Staging Test | อนุมัติทดสอบ |
| G6 | Production Deployment | ต้องได้รับอนุมัติ Production โดยเฉพาะ |

ห้ามตีความการอนุมัติ Gate หนึ่งเป็นการอนุมัติ Gate ถัดไป

# 20. Final Strategic Positioning

**GOZIPP Community Disaster Response Network**

"Connecting Communities. Coordinating Help. Saving Lives."

GOZIPP จะทำหน้าที่เป็น Digital Coordination Platform ที่เชื่อมโยงผู้ประสบภัย ทีมช่วยเหลือ และองค์กรชุมชนเข้าด้วยกัน

จุดแข็งของโครงการคือการนำแพลตฟอร์ม Mobility ที่มีอยู่แล้วมาต่อยอดเป็น Public Benefit Network โดยใช้บัญชีสมาชิกเดิมและโครงสร้างระบบที่มีอยู่ให้เกิดประโยชน์สูงสุด

เป้าหมายระยะยาวคือการพัฒนา GOZIPP จาก Mobility Platform ไปสู่ Community Mobility & Disaster Assistance Network ที่สามารถขยายผลได้ในระดับชุมชน จังหวัด และเครือข่ายองค์กร

**Document Status: R1.0 – Proposed / Ready for Design Review**

**Source Code Changes: NONE**
**Database Changes: NONE**
**Redis Changes: NONE**
**Production Changes: NONE**
