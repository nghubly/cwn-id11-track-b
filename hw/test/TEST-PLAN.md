# Test Plan · ShopSnap (D2)

**ระบบ:** ShopSnap ข้อ 4 แทร็ก B · ป้าย `hw-11b-26wzgy` · **ผู้เขียน:** Claude Code (`claude` · Anthropic) · **ผู้ตรวจไขว้:** Codex CLI บัญชี `cyolo1` (OpenAI) → [PLAN-REVIEW.md](PLAN-REVIEW.md)
**อ้างอิง:** [REQUIREMENTS.md](../docs/REQUIREMENTS.md) · [TEST-DATA.md](../docs/TEST-DATA.md) · [PROBLEM.md](../docs/PROBLEM.md) · README โจทย์กลาง "ข้อกำหนดของเว็บเพื่อการตรวจ" · ผลสำรวจ [EXPLORATION.md](EXPLORATION.md)

## 1 · ขอบเขต

| อยู่ในแผน | นอกแผน (เหตุผล) |
|---|---|
| เว็บโหมดจำลอง (`AI_MODE=mock`) ครบ FR-01 – FR-13 · กติกา G1–G12 · R1–R4 ทุกค่าขอบใน TEST-DATA | ความแม่นยำของโมเดลจริง (NFR-02) และ SLO บน GPU (NFR-01 · NFR-03) → วัดในระยะ M · C บนเครื่องที่เช่า |
| NGINX จำลอง (`least_conn` · API key · failover · ล็อก · stream) ซึ่งใช้รูปแบบเดียวกับฝั่ง GPU | การทนโหลดของเว็บเกิน 300 แถว |
| สคริปต์เทรนแบบ `--dry-run` (FR-14) และ Live Training Dashboard (FR-16) กับข้อมูลจำลอง | เบราว์เซอร์อื่นนอกจาก Chromium |

## 2 · วิธีทดสอบและสภาพแวดล้อม

- **ระดับ:** E2E ด้วย Playwright (Chromium) ทุก Test Case · เลือกองค์ประกอบด้วย `data-testid` · `data-*` และข้อความในแถวผลสำหรับค่าที่แสดง · ไฟล์ [`hw/test/e2e/shopsnap.spec.ts`](e2e/shopsnap.spec.ts)
- **path (PLAN-REVIEW R-05):** ทุก path ในแผนนับจากรากของ repository · ระบบอยู่ที่ `hw/app/` · สคริปต์มี 2 สำเนาที่เหมือนกัน `hw/test/e2e/` (ส่งงาน D4) และ `hw/app/e2e/` (ทีม agent สร้าง) · สคริปต์หา `hw/app/` เองจากตำแหน่งไฟล์ (หรือตั้ง `APP_DIR`) · รัน: `cd hw/test/e2e && npm i && npx playwright install chromium && npx playwright test`
- **ระบบ:** 3 คำสั่ง `cd hw/app` · `cp .env.example .env` · `docker compose up -d --build` · `BASE_URL=http://127.0.0.1:3430` · รันตามลำดับใน worker เดียว (ฐานข้อมูลเดียว) · `POST /api/test/reset` ก่อนทุกกลุ่ม
- **ข้อมูล:** ชื่อไฟล์ตามรูปแบบจำลองใน TEST-DATA ส่วน 2–5 · สร้างด้วย `e2e/fixtures/make_fixtures.py` (Python + Pillow) · ไฟล์ขนาดตรงไบต์ต่อ `0x00` หลัง EOI
- **หลักฐาน:** ทุก Test Case อัดวิดีโอแล้วแปลงเป็น `hw/evidence/gif/TC-<รหัส>.gif` (≤ 20 วินาที · ≤ 3 MB) · ผลรายข้อจาก reporter JSON → [TEST-REPORT.md](TEST-REPORT.md)
- **การจัดผลที่ไม่ผ่าน:** `เว็บผิด` (ระบบไม่ตรง requirement) · `แผนผิด` (ผลที่คาดในแผนผิด) · `สคริปต์ผิด` (โค้ดทดสอบผิด/ไม่เสถียร) · ข้อที่รันไม่ได้ = `ไม่ได้รัน` พร้อมเหตุผล
- **ตรวจเสริมระดับ unit (ไม่นับเป็น Test Case ของแผน เพราะไม่ใช่ E2E):** TC-G5-2 · TC-G5-3 · TC-G5-4 · TC-ANS-1..5 ใน TEST-DATA อยู่ใน `web/tests/dispatcher.test.ts` · `web/tests/answer.test.ts` · `ai/tests/test_answer.py` (vitest 220 ข้อ · pytest 41 + 209 ข้อ ตาม `app/TEST-RESULT.md`)

## 3 · Test Case

`★` = Test Case ขั้นต่ำของไฟล์โจทย์ (22 ข้อ) · ผลที่คาดของ R/PRI/MOCK คือ `data-status` ของแถวใน `/results` หลังได้สถานะสุดท้าย · **ค่าที่แสดง (PLAN-REVIEW R-04):** ข้อความในแถวต้องมี `หมวดหมู่` ตามตัวอักษร k (ชื่อไฟล์ผิดรูปแบบ = Apparel) · `เพศ: Unisex · สี: Black` · `ความเชื่อมั่น: <f>%` (ผิดรูปแบบ = 90%) · `ขนาดภาพ` ตามไฟล์จริง (ปกติ 60 × 80 · `_w49` = 49 × 80 · `_h49` = 80 × 49) · TC-R1-7 และ TC-MOCK-3 มี 2 ไฟล์ จึงเป็น 2 เทสต์ที่ใช้รหัสเดียวกัน (PLAN-REVIEW R-02)

### 3.1 เปิดระบบ เข้าสู่ระบบ และความปลอดภัย (FR-01 · FR-11 · NFR-04 · NFR-05)

| รหัส | ขั้นตอน | ผลที่คาด |
|---|---|---|
| TC-AUTH-1 | `GET /api/health` | 200 `{"status":"ok"}` |
| TC-AUTH-2 | `/login` รหัสผ่านผิด | `login-error` แสดง · ยังอยู่ `/login` |
| TC-AUTH-3 | `staff1` · `staff2` · `reviewer1` · `admin1` เข้าสู่ระบบ | ไปหน้าตามบทบาท · `build-stamp` มี `hw-11b-26wzgy` · `mock` · commit · เวลา UTC |
| TC-SEC-1 | ล็อกอินแล้วอ่าน cookie · เรียก `POST /api/test/reset` ไม่มี `X-Test-Key` | cookie `HttpOnly` + `SameSite=Lax` · `document.cookie` ว่าง · API ทดสอบตอบ 403 |

### 3.2 ค่าขอบ R1–R4 · G7 · โหมดจำลอง (FR-05 · FR-06 · FR-12)

| รหัส | กติกา · เส้น | ไฟล์ | ขนาดภาพ | `conf_pct` | L | สถานะที่คาด |
|---|---|---|---|---|---|---|
| TC-R1-1 ★ | R1 · เส้น 50 ต่ำกว่า | `kA_f49_d100.jpg` | 60 × 80 | 49 | 100 | `ALERT` |
| TC-R1-2 ★ | R1 · เส้น 50 เท่ากับ | `kA_f50_d100.jpg` | 60 × 80 | 50 | 100 | `WARN` |
| TC-R1-3 ★ | R1 · เส้น 50 สูงกว่า | `kA_f51_d100.jpg` | 60 × 80 | 51 | 100 | `WARN` |
| TC-R1-4 ★ | R1 · เส้น 80 ต่ำกว่า | `kA_f79_d100.jpg` | 60 × 80 | 79 | 100 | `WARN` |
| TC-R1-5 ★ | R1 · เส้น 80 เท่ากับ | `kA_f80_d100.jpg` | 60 × 80 | 80 | 100 | `OK` |
| TC-R1-6 ★ | R1 · เส้น 80 สูงกว่า | `kA_f81_d100.jpg` | 60 × 80 | 81 | 100 | `OK` |
| TC-R2-1 ★ | R2 · เส้น 20 ต่ำกว่า | `kA_f90_d19.jpg` | 60 × 80 | 90 | 19 | `WARN` |
| TC-R2-2 ★ | R2 · เส้น 20 เท่ากับ | `kA_f90_d20.jpg` | 60 × 80 | 90 | 20 | `OK` |
| TC-R2-3 ★ | R2 · เส้น 20 สูงกว่า | `kA_f90_d21.jpg` | 60 × 80 | 90 | 21 | `OK` |
| TC-R2-4 ★ | R2 · เส้น 200 ต่ำกว่า | `kA_f90_d199.jpg` | 60 × 80 | 90 | 199 | `OK` |
| TC-R2-5 ★ | R2 · เส้น 200 เท่ากับ | `kA_f90_d200.jpg` | 60 × 80 | 90 | 200 | `OK` |
| TC-R2-6 ★ | R2 · เส้น 200 สูงกว่า | `kA_f90_d201.jpg` | 60 × 80 | 90 | 201 | `WARN` |
| TC-R3-1 ★ | R3 · Personal Care | `kP_f90_d100.jpg` | 60 × 80 | 90 | 100 | `WARN` |
| TC-R3-2 ★ | R3 · Apparel | `kA_f90_d100.jpg` | 60 × 80 | 90 | 100 | `OK` |
| TC-R3-3 ★ | R3 · Accessories | `kC_f90_d100.jpg` | 60 × 80 | 90 | 100 | `OK` |
| TC-R3-4 ★ | R3 · Footwear | `kF_f90_d100.jpg` | 60 × 80 | 90 | 100 | `OK` |
| TC-R4-1 ★ | R4 · เส้น 50 ต่ำกว่า | `kA_f90_d100_w49.jpg` | **49 × 80** | 90 | 100 | `INVALID` |
| TC-R4-2 ★ | R4 · เส้น 50 เท่ากับ | `kA_f90_d100_w50.jpg` | **50 × 80** | 90 | 100 | `OK` |
| TC-R4-3 ★ | R4 · เส้น 50 สูงกว่า | `kA_f90_d100_w51.jpg` | **51 × 80** | 90 | 100 | `OK` |
| TC-PRI-1 ★ | G7 · R1 `ALERT` + R3 `WARN` | `kP_f40_d100.jpg` | 60 × 80 | 40 | 100 | `ALERT` |
| TC-PRI-2 ★ | G7 · R4 + R1 `ALERT` | `kA_f40_d100_w49.jpg` | **49 × 80** | 40 | 100 | `INVALID` |
| TC-MOCK-1 ★ | ชื่อไม่ตรงรูปแบบ | `shirt.jpg` | 60 × 80 | 90 | 100 | `OK` (ค่าตั้งต้น `kA_f90_d100`) |
| TC-R4-4 | R4 · ด้านสั้นเป็นความสูง | `kA_f90_d100_h49.jpg` | **80 × 49** | 90 | 100 | `INVALID` |
| TC-R1-7 | R1 · ค่าสุดขอบ | `kA_f0_d100.jpg` · `kA_f100_d100.jpg` | 60 × 80 | 0 · 100 | 100 | `ALERT` · `OK` |
| TC-R2-7 | R2 · คำบรรยายว่าง | `kA_f90_d0.jpg` | 60 × 80 | 90 | 0 | `WARN` |
| TC-PRI-3 | G7 · R2 + R3 (`WARN` ทั้งคู่) | `kP_f90_d19.jpg` | 60 × 80 | 90 | 19 | `WARN` |
| TC-PRI-4 | G7 · R1 `WARN` + R2 + R3 | `kP_f60_d250.jpg` | 60 × 80 | 60 | 250 | `WARN` |
| TC-MOCK-2 | ข้อความต่อท้าย | `kC_f85_d30_a.jpg` | 60 × 80 | 85 | 30 | `OK` |
| TC-MOCK-3 | ค่าเกินช่วง | `kA_f101_d100.jpg` · `kA_f90_d2001.jpg` | 60 × 80 | 90 | 100 | `OK` (ค่าตั้งต้น) |
| TC-MOCK-4 | PNG ผ่านเส้นทางเดียวกัน | `kP_f90_d100.png` | 60 × 80 | 90 | 100 | `WARN` |

### 3.3 การส่งชุด G1 · G2 · G3 (FR-02 · FR-03)

| รหัส | ข้อมูล | ผล |
|---|---|---|
| TC-G1-1 | 0 | ปฏิเสธ · `submit-error` |
| TC-G1-2 | 1 | รับ |
| TC-G1-3 | 29 | รับ |
| TC-G1-4 | 30 | รับ · ได้สถานะสุดท้ายครบภายใน 60 วินาที |
| TC-G1-5 | 31 | ปฏิเสธทั้งชุด · ไม่มีแถวใหม่ใน `/results` |
| TC-G2-1 | `kA_f90_d100_m1.jpg` (5,242,879 ไบต์) | รับ |
| TC-G2-2 | `kA_f90_d100_eq.jpg` (5,242,880 ไบต์) | รับ |
| TC-G2-3 | `kA_f90_d100_p1.jpg` + ไฟล์ดีอีก 2 ไฟล์ (5,242,881 ไบต์) | ปฏิเสธทั้งชุด (3 ไฟล์ไม่ถูกบันทึก) |
| TC-G2-4 | `kA_f90_d100.png` (≈ 1 KB) | รับ |
| TC-G2-5 | `kA_f90_d100.gif` (≈ 1 KB) | ปฏิเสธ |
| TC-G2-6 | `fake.jpg` (ข้อความธรรมดาแต่นามสกุล .jpg) (20 ไบต์) | ปฏิเสธ (magic bytes ไม่ตรง) |
| TC-G3-1 | 4 | รับ · `data-urgent="true"` |
| TC-G3-2 | 5 | รับ · `data-urgent="true"` |
| TC-G3-3 | 6 | ปฏิเสธทั้งชุด |
| TC-G3-4 | ไม่ติ๊ก 6 รูป | รับ · `data-urgent="false"` |

### 3.4 Dispatcher G4 · G5 · G6 (FR-03 · FR-04 · NFR-06)

**การเตรียมสภาพของ G6 ทุกข้อ (PLAN-REVIEW R-03):** (1) `POST /api/test/reset` (2) `POST /api/test/dispatcher {"paused":true}` (3) `staff1` ส่งชุดปกติครั้งละ 30 รูป (`kA_f90_d100_q1..30`) จนรายการปกติที่ค้าง = P (ชุดสุดท้ายส่งเท่าที่เหลือ) และตรวจว่า `/results` มี P แถว `data-urgent="false"` ที่ `data-seq` ว่าง (4) ส่งชุดทดสอบ ตรวจรหัส HTTP · `Retry-After` · จำนวนแถวไม่เพิ่มเมื่อถูกปฏิเสธ (5) คืนสภาพด้วย `{"paused":false}` แล้ว reset ก่อนข้อถัดไป

| รหัส | ขั้นตอน | ผล |
|---|---|---|
| TC-G4-1 | reset → หยุด Dispatcher → `staff1` ส่งปกติ 10 (`kA_f90_d100_n01..10`) → `staff2` ส่งด่วน 5 (`kA_f90_d100_ua1..5`) → `staff1` ส่งด่วน 5 (`kA_f90_d100_ub1..5`) → เปิด Dispatcher | เรียงตาม `data-seq` ได้ `U U U U N U U U U N U U N N N N N N N N` (U = ด่วน · N = ปกติ) · ด่วนติดกันไม่เกิน 4 · ด่วนทุกรูป `seq` < ปกติรูปที่ 3 · ในกลุ่มเดียวกันเรียงตามเวลาที่รับ |
| TC-G4-2 | หยุด → ส่งด่วน 5 + 5 อย่างเดียว → เปิด | ด่วน 10 รูป `seq` 1–10 ติดกัน (ไม่มีปกติรอ) |
| TC-G4-3 | หยุด → ส่งปกติ 3 รูปในชุดเดียว (`kA_f90_d100_1..3`) → เปิด | `seq` 1–3 ตามลำดับไฟล์ในชุด (`recv_no`) |
| TC-G5-1 | ชุด 3 รูป: `kA_f90_d100_fail2.jpg` · `kA_f90_d100_poison.jpg` · `kA_f90_d100.jpg` | `fail2` → `OK` `data-attempts="3"` · `poison` → `ERROR` `data-attempts="3"` · รูปปกติ → `OK` `data-attempts="1"` |
| TC-G5-5 | `poison` แล้วส่งรูปเดิมใหม่ (ชื่อเปลี่ยนเป็น `kA_f90_d100.jpg`) | รายการใหม่ได้ `OK` · รายการเก่ายังเป็น `ERROR` |
| TC-G6-1 | หยุด Dispatcher · P = 170 · ส่ง ปกติ 29 (P + n = 199) | 201 รับ |
| TC-G6-2 | หยุด Dispatcher · P = 170 · ส่ง ปกติ 30 (200) | 201 รับ |
| TC-G6-3 | หยุด Dispatcher · P = 200 · ส่ง ปกติ 1 (201) | 429 · `Retry-After: 60` · ไม่บันทึก |
| TC-G6-4 | หยุด Dispatcher · P = 200 · ส่ง ปกติ 8 (208) | 429 · `Retry-After: 60` |
| TC-G6-5 | หยุด Dispatcher · P = 200 · ส่ง ปกติ 9 (209) | 429 · `Retry-After: 120` |
| TC-G6-6 | หยุด Dispatcher · P = 190 · ส่ง ปกติ 27 (217) | 429 · `Retry-After: 180` |
| TC-G6-7 | หยุด Dispatcher · P = 200 · ส่ง ด่วน 5 | 201 รับ |
| TC-G6-8 | หยุด Dispatcher · P = 200 + ด่วนค้าง 5 · ส่ง ปกติ 1 (ด่วนไม่นับ) | 429 · `Retry-After: 60` |
| TC-EXP-1 | (จาก EXPLORATION ข้อสังเกต 2) หยุด → ปกติ 2 (`kA_f90_d100_fail2.jpg` + `kA_f90_d100_n01.jpg`) + ด่วน 5 → เปิด | `seq` ของ `fail2` ไม่เปลี่ยนหลังลองซ้ำ · ลำดับ 4 : 1 ยังถูก · `fail2` จบ `OK` `data-attempts="3"` |
| TC-EXP-2 | (จาก EXPLORATION ข้อสังเกต 3) คิวปกติ 200 → ส่ง 1 รูปผ่านหน้า `/submit` | `submit-error` บอกเวลาที่ตรงกับ `Retry-After` (60 วินาที) |

### 3.5 การแก้ผล G8 (FR-07)

| รหัส | เหตุผล | code point หลัง trim | ผล |
|---|---|---|---|
| TC-G8-1 | `หมวดผิด12` | 9 | ปฏิเสธ · `override-error` |
| TC-G8-2 | `หมวดผิด123` | 10 | รับ · `data-status="WARN"` · `data-original-status="OK"` |
| TC-G8-3 | `หมวดผิด1234` | 11 | รับ |
| TC-G8-4 | `"   abcdefghi   "` | 9 | ปฏิเสธ (ช่องว่างหัวท้ายไม่นับ) |
| TC-G8-5 | `staff1` / `admin1` | — | ไม่เห็น `override-open` · `POST /api/items/{id}/override` → 403 |

### 3.6 รายงาน G9 · G10 · G11 (FR-08)

ส่งในวันเดียวกันใน `U1` · ไฟล์ต่อสถานะ: OK = `kA_f90_d100` · WARN = `kA_f60_d100` · ALERT = `kA_f40_d100` · INVALID = `kA_f90_d100_w49` · ERROR = `poison`

| รหัส | OK | WARN | ALERT | INVALID | ERROR | `data-ok-rate` | `data-alert` |
|---|---|---|---|---|---|---|---|
| TC-G9-1 | 0 | 0 | 0 | 2 | 1 | `NA` | `none` |
| TC-G9-2 | 7 | 2 | 1 | 2 | 1 | `70.0` | `red` |
| TC-G9-3 | 2 | 1 | 0 | 0 | 0 | `66.7` | `red` |
| TC-G9-4 | 1 | 15 | 0 | 0 | 0 | `6.3` (6.25 ปัดครึ่งขึ้น) | `red` |
| TC-G10-1 | 125 | 42 | 0 | 0 | 0 | `74.9` (74.85) | `red` |
| TC-G10-2 | 3 | 1 | 0 | 0 | 0 | `75.0` | `none` |
| TC-G10-3 | 127 | 42 | 0 | 0 | 0 | `75.1` (75.15) | `none` |
| TC-G9-5 | TC-G10-2 แล้ว `reviewer1` แก้ OK 1 รายการเป็น WARN | | | | | `50.0` | `red` |

| รหัส | ขั้นตอน | ผล |
|---|---|---|
| TC-G11-1 | หลัง TC-G9-2 ใน `U1` (`U2` ไม่มีรายการ) กด `report-export-csv` | ดาวน์โหลด CSV 3 บรรทัดตรงกับ TEST-DATA G11 (`U1,13,7,2,1,2,1,70.0` · `U2,0,…,NA`) และตรงกับ `report-row` |

### 3.7 สิทธิ์ G12 (FR-10)

| รหัส | ผู้ใช้ | การกระทำ | ผล |
|---|---|---|---|
| TC-G12-1 | `staff2` | เปิด `/results` หลัง `staff1` ส่ง 3 รูป | ไม่มีแถว `data-unit="U1"` |
| TC-G12-2 | `reviewer1` | เปิด `/results` | เห็นทั้ง `U1` และ `U2` |
| TC-G12-3 | `admin1` | เปิด `/submit` · `POST /api/batches` · `POST /api/items/{id}/override` · `/report` | 403 หรือกลับ `/login` ทุกข้อ |
| TC-G12-4 | `staff1` | เปิด `/telemetry` · `/report` | 403 หรือกลับ `/login` |
| TC-G12-5 | ยังไม่เข้าสู่ระบบ | เปิด `/results` · เรียก `GET /api/items` | กลับ `/login` · 401 |

### 3.8 NGINX จำลอง · Failover · `/telemetry` (FR-09 · FR-12 · NFR-03 แบบจำลอง)

| รหัส | ขั้นตอน | ผล |
|---|---|---|
| TC-NGX-1 | ส่ง 30 รูป `kA_f90_d100_<i>` | `upstream-row` 2 แถว `data-count` > 0 ทั้งคู่ · `hw/app/logs/nginx_access.log` มี 2 ที่อยู่ upstream และป้าย `hw-11b-26wzgy` (V15) |
| TC-NGX-2 | `docker compose stop mock-ai-1` → รอ 10 วินาที → ส่ง 20 รูป | ครบ 20 ไม่มี `ERROR` · `upstream-row` ของ mock-ai-1 `data-state="down"` (V16) |
| TC-NGX-3 | `docker compose exec web curl -s -o /dev/null -w "%{http_code}" -X POST http://nginx:8080/v1/chat/completions` (ไม่ใส่ `Authorization`) | 401 |
| TC-NGX-4 | `X-Request-Id` ใน `data-request-id` | ตรงกับคอลัมน์แรกในล็อกแบบ 1 : 1 |
| TC-NGX-5 | ยิง `stream: true` ผ่าน NGINX จำลอง | ได้ chunk ทยอยมา (ไม่ถูก buffer) จบด้วย `[DONE]` และมี `usage.completion_tokens` (ใช้ซ้อม `loadgen`) |

### 3.9 สคริปต์ AI และ Dashboard แบบไม่ใช้ GPU (FR-14 · FR-15 · FR-16)

| รหัส | ขั้นตอน | ผล |
|---|---|---|
| TC-AI-1 | `python3 ai/train/train.py --dry-run --dry-run-steps 20` (ไม่มี GPU · ไม่มี torch) | exit 0 · เขียน `train-log.csv` (มีแถว step) · `val-log.csv` · `train-config.json` ที่มี `seed` = 3029170927 และ `image_size` |
| TC-AI-2 | `python3 -m pytest -q ai/` (answer · image · metrics · run_eval · loadgen · summarize) | ผ่านทั้งหมด · `answer.py` ให้ผลเท่า `answer.ts` บนชุด TC-ANS |
| TC-DASH-1 | `python3 dashboard/feed.py --dry-run` แล้วเปิด `http://127.0.0.1:8765/` ในเบราว์เซอร์ 1280 × 720 | หน้า 4 ช่องแสดงครบ · กราฟ train loss มีจุดเพิ่มขึ้นภายใน 10 วินาที · ไม่มี error ใน console |

## 4 · Traceability (Requirement → Test Case)

| Requirement / กติกา | Test Case |
|---|---|
| FR-01 เข้าสู่ระบบ | TC-AUTH-2 · TC-AUTH-3 |
| FR-02 ส่งรูปเป็นชุด | TC-G1-1..5 · TC-G2-1..6 · TC-G3-1..4 |
| FR-03 Outbox | TC-G1-5 · TC-G2-3 · TC-G4-3 · TC-G6-1..8 |
| FR-04 Dispatcher | TC-G4-1..3 · TC-G5-1 · TC-G5-5 · TC-EXP-1 |
| FR-05 แปลงผลเป็นสถานะ | TC-R1-1..7 · TC-R2-1..7 · TC-R3-1..4 · TC-R4-1..4 · TC-PRI-1..4 |
| FR-06 /results | TC-R* (data-status) · TC-G12-1 · TC-G12-2 · TC-NGX-4 |
| FR-07 แก้ผล | TC-G8-1..5 · TC-G9-5 |
| FR-08 /report + CSV | TC-G9-1..5 · TC-G10-1..3 · TC-G11-1 |
| FR-09 /telemetry | TC-NGX-1 · TC-NGX-2 |
| FR-10 สิทธิ์ | TC-G12-1..5 · TC-G8-5 |
| FR-11 build-stamp + health | TC-AUTH-1 · TC-AUTH-3 |
| FR-12 โหมดจำลอง + API ทดสอบ | TC-MOCK-1..4 · TC-G5-1 · TC-NGX-3 · TC-NGX-5 · TC-SEC-1 |
| FR-13 BUG_MODE | TC-R1-1..7 · TC-R2-1..7 · TC-R3-1..4 · TC-R4-1..4 · TC-PRI-1..4 · TC-G1 · TC-G3 · TC-G4 · TC-G5-1 · TC-G6-1..8 · TC-G8 · TC-G9 · TC-G10 รันซ้ำทั้งชุดกับ `BUG_MODE=1` ใน D5 · ผ่านเมื่อชุดเดียวกันผ่านครบที่ `BUG_MODE=0` และไม่ผ่านอย่างน้อย 1 TC ต่อบั๊กที่ `BUG_MODE=1` → [BUG-HUNT.md](BUG-HUNT.md) (PLAN-REVIEW R-01) |
| FR-14 เตรียมข้อมูลและเทรน | TC-AI-1 |
| FR-15 Serving และการวัด | TC-AI-2 · TC-NGX-5 |
| FR-16 Dashboard | TC-DASH-1 |
| G1 | TC-G1-1..5 |
| G2 | TC-G2-1..6 |
| G3 | TC-G3-1..4 |
| G4 | TC-G4-1..3 · TC-EXP-1 |
| G5 | TC-G5-1 · TC-G5-5 (+ unit TC-G5-2..4) |
| G6 | TC-G6-1..8 · TC-EXP-2 |
| G7 | TC-PRI-1..4 · TC-R4-1 |
| G8 | TC-G8-1..5 |
| G9 | TC-G9-1..5 |
| G10 | TC-G10-1..3 |
| G11 | TC-G11-1 |
| G12 | TC-G12-1..5 |
| R1 | TC-R1-1..7 |
| R2 | TC-R2-1..7 |
| R3 | TC-R3-1..4 |
| R4 | TC-R4-1..4 |
| NFR-03 Failover (จำลอง) | TC-NGX-2 |
| NFR-04 เวลาเปิดระบบ | TC-AUTH-1 (ภายใน 600 วินาที) |
| NFR-05 ความปลอดภัย | TC-SEC-1 · TC-NGX-3 |
| NFR-06 ความถูกต้องและร่องรอย | TC-NGX-4 · TC-G5-1 |
| NFR-08 ทดสอบได้ | ทุก TC ใช้ `data-testid` / `data-*` |

## 5 · Exit Criteria (ตัวเลข)

| # | เกณฑ์ | ค่า |
|---|---|---|
| EC-1 | Test Case ★ ขั้นต่ำของโจทย์ผ่าน | **22/22 (100%)** |
| EC-2 | Test Case ทั้งหมดของแผนผ่าน (`BUG_MODE=0`) | **≥ 95%** และไม่มีข้อไม่ผ่านที่เป็น `เว็บผิด` ในกลุ่ม G4 · G5 · G6 · G12 |
| EC-3 | ข้อไม่ผ่านทุกข้อมีการจัดประเภท (เว็บผิด / แผนผิด / สคริปต์ผิด) และสาเหตุ | **100%** |
| EC-4 | ทุก Test Case มี GIF ใน `evidence/gif/` | **91/91** · ไฟล์ละ ≤ 3 MB |
| EC-5 | `/api/health` ตอบ 200 หลัง 3 คำสั่ง | **≤ 600 วินาที** |
| EC-6 | `BUG_MODE=1` (D5) จับบั๊กได้ | **≥ 2 จาก 3** โดยไม่เปิด `BUGS-SECRET.md` ก่อน |

## 6 · สรุปจำนวน

Test Case ทั้งหมด **91 ข้อ** (★ 22 ข้อ) · ทุก FR-01 – FR-16 และกติกา G1–G12 · R1–R4 มีอย่างน้อย 1 ข้อ
