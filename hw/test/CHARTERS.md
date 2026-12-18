# Test Charters · ShopSnap (D1)

รูปแบบ: **Explore** <พื้นที่> **with** <เครื่องมือ/ข้อมูล> **to discover** <ความเสี่ยง> · แต่ละใบกำหนดเวลา 15–20 นาที
เขียนผลที่คาดไว้ **ก่อน** สำรวจ · ผลที่พบจริงอยู่ใน [EXPLORATION.md](EXPLORATION.md)

ระบบที่สำรวจ: โหมดจำลอง (`cp .env.example .env` → `docker compose up -d --build`) · `http://127.0.0.1:3430` · `BUG_MODE=0`
เครื่องมือ: `playwright-cli` (Chromium ผ่าน CLI · snapshot + eval + screenshot) · ภาพทดสอบ 60 × 80 ตั้งชื่อตามรูปแบบจำลอง `k<A|C|F|P>_f<conf>_d<L>.jpg` (สร้างด้วย `e2e/fixtures/make_fixtures.py`)

---

## CH-1 · การส่งชุดผ่านหน้า `/submit` ที่ขอบของ G1 · G2 · G3

**Explore** หน้า `/submit` ในบทบาท `staff1` **with** ชุดภาพ 0 · 1 · 30 · 31 ไฟล์, ไฟล์ GIF, ไฟล์ปลอมนามสกุล `.jpg`, ชุดด่วน 5 และ 6 ภาพ **to discover** ว่าการปฏิเสธเกิดทั้งชุดจริง ข้อความบอกผู้ใช้ชัด และไม่มีรายการหลุดเข้า Outbox

ผลที่คาดไว้ (ก่อนสำรวจ):
1. กดส่งโดยไม่เลือกไฟล์ → `submit-error` ไม่มีแถวใหม่
2. 31 ไฟล์ หรือชุดที่มีไฟล์ปลอม/GIF 1 ไฟล์ → ปฏิเสธทั้งชุด · `/results` ไม่มีแถวใหม่สักแถว
3. ชุดด่วน 6 ภาพ → ปฏิเสธพร้อมข้อความเรื่องด่วนไม่เกิน 5 · ชุดด่วน 5 ภาพ → ทุกแถว `data-urgent="true"`
4. ชุด 30 ภาพปกติได้สถานะสุดท้ายครบภายใน 60 วินาที

## CH-2 · ผลและการแก้ผลบนหน้า `/results` (R1–R4 · G7 · G8 · G12)

**Explore** หน้า `/results` และกล่องแก้ผล **with** บัญชี `staff1` · `staff2` · `reviewer1` · `admin1` และภาพ `kA_f80_d100` · `kA_f79_d100` · `kP_f90_d100` · `kA_f90_d19` · `kA_f40_d100_w49` **to discover** การรั่วของข้อมูลข้ามร้าน สิทธิ์การแก้ผล การเก็บสถานะเดิม และการรวมสถานะเมื่อหลายกติกาชนกัน

ผลที่คาดไว้:
1. `staff2` (U2) ไม่เห็นแถวของ `staff1` (U1) · `reviewer1` เห็นทั้งสองร้าน
2. `kA_f80_d100` → `OK` · `kA_f79_d100` → `WARN` · `kP_f90_d100` → `WARN` (R3) · `kA_f90_d19` → `WARN` (R2) · `kA_f40_d100_w49` → `INVALID` (G7 ชนะ ALERT)
3. `override-open` เห็นเฉพาะ `reviewer1` · เหตุผล 9 ตัวอักษรถูกปฏิเสธใน `override-error` · 10 ตัวอักษรรับ
4. หลังแก้ `data-status` เป็นค่าใหม่ แต่ `data-original-status` ยังเป็นค่าเดิม

## CH-3 · รายงานรายวันและ CSV (G9 · G10 · G11)

**Explore** หน้า `/report` **with** `reviewer1` ข้อมูลที่ผสม OK · WARN · ALERT · INVALID · ERROR และการเปลี่ยนวันที่ใน `report-date` **to discover** ความไม่ตรงกันระหว่างตัวเลขบนหน้า CSV และสูตร ok_rate รวมถึงการแสดงผลเมื่อไม่มีข้อมูล

ผลที่คาดไว้:
1. `data-ok-rate` = OK ÷ (OK + WARN + ALERT) × 100 ปัดครึ่งขึ้น 1 ตำแหน่ง · ไม่นับ INVALID และ ERROR · `data-alert="red"` เมื่อต่ำกว่า 75.0
2. ร้านที่ไม่มีรายการแสดง `NA` และ `data-alert="none"`
3. CSV ตรงกับ `report-row` และใช้สถานะหลังแก้
4. วันที่ไม่มีข้อมูล → ทุกร้าน `NA` ไม่มี error บนหน้า

## CH-4 · ลำดับงาน ลองซ้ำ และ upstream (G4 · G5 · G6 · `/telemetry`)

**Explore** Dispatcher ผ่าน `/api/test/dispatcher` · `/results` · `/telemetry` **with** `admin1` ภาพ `fail2` · `poison` และชุดปกติ + ด่วนที่ส่งขณะหยุด Dispatcher **to discover** การหยิบงานผิดลำดับ การลองซ้ำเกิน 3 ครั้ง และสถานะ upstream ที่ไม่ตรงกับล็อกของ NGINX

ผลที่คาดไว้:
1. หยุด Dispatcher → ส่งปกติ 5 + ด่วน 5 → เปิด → `data-seq` ของด่วน 4 ใบแรกมาก่อน แล้วปกติ 1 ใบ สลับ 4 : 1
2. `fail2` → `OK` · `data-attempts=3` · `poison` → `ERROR` · `data-attempts=3`
3. `/telemetry` แสดง 2 upstream `data-state="up"` และ `data-count` รวมเท่ากับจำนวนคำตอบในล็อก
4. คิวปกติ 200 รายการ + ส่งอีก 1 → 429 พร้อม `Retry-After` และข้อความใน `submit-error`
