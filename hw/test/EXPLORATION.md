# Exploration · ShopSnap (D1)

ผลที่พบจริงจากการสำรวจตาม [CHARTERS.md](CHARTERS.md) · 2026-12-16 · ระบบขึ้นด้วย 3 คำสั่งบนเครื่องเรา (`http://127.0.0.1:3430` · `BUG_MODE=0` · `AI_MODE=mock`)
เครื่องมือ: `playwright-cli -s=ex` (open · fill · click · upload · select · eval · screenshot) + `curl` สำหรับนับแถวผ่าน API และสร้างคิว 200 รายการ · ภาพหน้าจออยู่ใน [evidence/exploration/](evidence/exploration/)

แต่ละแถวเขียน **ผลที่คาด** (คัดจาก CHARTERS.md ซึ่งเขียนก่อนสำรวจ) แล้วจึงตามด้วย **ผลที่พบ** · ป้ายผล: ✅ ตรงที่คาด

สรุป: **4 ใบ · 16 ผลที่คาดไว้ · ตรง 16 · ไม่พบข้อบกพร่อง** · มีข้อสังเกต 3 ข้อด้านล่าง

## CH-1 · `/submit` ที่ขอบของ G1 · G2 · G3

| # | สิ่งที่ทำ | ผลที่คาด | ผลที่พบ | ผล |
|---|---|---|---|---|
| 1 | กดส่งโดยไม่เลือกไฟล์ | `submit-error` · ไม่มีแถวใหม่ | `submit-error` = "ส่งได้ชุดละ 1–30 รูป (ชุดนี้มี 0 รูป)" · แถว 0 | ✅ |
| 2 | `kA_f90_d100.jpg` + `fake.jpg` | ปฏิเสธทั้งชุด · ไม่มีแถวใหม่สักแถว | "ไฟล์ fake.jpg ไม่ใช่ภาพ JPG หรือ PNG" · แถว 0 ([ภาพ](evidence/exploration/ch1-fake-rejected.png)) | ✅ |
| 2 | `.jpg` + `.gif` | ปฏิเสธทั้งชุด · ไม่มีแถวใหม่สักแถว | "ไฟล์ kA_f90_d100.gif ไม่ใช่ภาพ JPG หรือ PNG" · แถว 0 | ✅ |
| 2 | 31 ไฟล์ | ปฏิเสธทั้งชุด · ไม่มีแถวใหม่สักแถว | "ส่งได้ชุดละ 1–30 รูป (ชุดนี้มี 31 รูป)" · แถว 0 ([ภาพ](evidence/exploration/ch1-31-rejected.png)) | ✅ |
| 3 | ด่วน 6 ภาพ | ปฏิเสธพร้อมข้อความเรื่องด่วนไม่เกิน 5 | "ชุดด่วนส่งได้ไม่เกิน 5 รูป (ชุดนี้มี 6 รูป)" · แถว 0 | ✅ |
| 3 | ด่วน 5 ภาพ | ทุกแถว `data-urgent="true"` | 5 แถว `data-urgent="true"` สถานะ `OK` ทุกแถว ([ภาพ](evidence/exploration/ch1-urgent5-results.png)) | ✅ |
| 4 | ชุดปกติ 30 ภาพผ่านหน้าเว็บ | สถานะสุดท้ายครบภายใน 60 วินาที | สถานะสุดท้ายครบ 30 แถวใน **2 วินาที** | ✅ |

## CH-2 · `/results` และการแก้ผล

| # | สิ่งที่ทำ | ผลที่คาด | ผลที่พบ | ผล |
|---|---|---|---|---|
| 1 | `staff2` เปิด `/results` | ไม่เห็นแถวของ `staff1` (U1) | เห็นแถวเดียวของตัวเอง `kC_f90_d100 = OK / U2` · `override-open` 0 ปุ่ม | ✅ |
| 1 | `reviewer1` เปิด `/results` | เห็นทั้งสองร้าน · มี `override-open` | เห็น 6 แถวทั้ง U1 และ U2 · `override-open` 6 ปุ่ม | ✅ |
| 2 | ภาพชุดค่าขอบ (`staff1`) | `f80` OK · `f79` WARN · `kP` WARN (R3) · `d19` WARN (R2) · `f40_w49` INVALID (G7 ชนะ ALERT) | `kA_f80_d100 = OK` · `kA_f79_d100 = WARN` · `kP_f90_d100 = WARN` · `kA_f90_d19 = WARN` · `kA_f40_d100_w49 = INVALID` ([ภาพ](evidence/exploration/ch2-staff1-results.png)) | ✅ |
| 3 | แก้ `kA_f79_d100` เหตุผล 9 ตัว | ถูกปฏิเสธใน `override-error` | `override-error` = "เหตุผลต้องยาวอย่างน้อย 10 ตัวอักษร" ([ภาพ](evidence/exploration/ch2-override-9chars.png)) | ✅ |
| 4 | เหตุผล 10 ตัว → `OK` | รับ · `data-status` ค่าใหม่ · `data-original-status` ค่าเดิม | `data-status="OK"` · `data-original-status="WARN"` | ✅ |
| — | `admin1` เปิด `/results` (ตรวจเพิ่ม ไม่อยู่ใน charter) | ไม่มีสิทธิ์ (G12) | หน้า 403 "ไม่มีสิทธิ์เข้าหน้านี้" | ✅ |

## CH-3 · `/report` และ CSV

ข้อมูล U1 วันนี้: OK 2 (`f80` + `f79` ที่แก้เป็น OK) · WARN 2 · ALERT 1 (`kA_f40`) · INVALID 1 · ERROR 1 (`poison`) · U2: OK 1

| # | สิ่งที่ทำ | ผลที่คาด | ผลที่พบ | ผล |
|---|---|---|---|---|
| 1 | เปิด `/report` (ค่าเริ่มต้น `2026-12-16`) | U1 ok_rate = 2 ÷ (2+2+1) = `40.0` ไม่นับ INVALID/ERROR · ใช้สถานะหลังแก้ · `red` เพราะ < 75.0 | U1 `data-ok-rate="40.0"` `data-alert="red"` `total=7` · U2 `100.0` `none` ([ภาพ](evidence/exploration/ch3-report-today.png)) | ✅ |
| 3 | `GET /api/report.csv?date=2026-12-16` | CSV ตรงกับ `report-row` และใช้สถานะหลังแก้ | `date,unit,total,ok,warn,alert,invalid,error,ok_rate` + 2 แถวตรงกับ `report-row` · `Content-Disposition: attachment` | ✅ |
| 2, 4 | เปลี่ยน `report-date` เป็น `2026-12-01` | ทุกร้าน `NA` · `data-alert="none"` · ไม่มี error บนหน้า | ทั้ง 2 ร้าน `NA` `none` total 0 ไม่มี error | ✅ |

## CH-4 · ลำดับงาน ลองซ้ำ และ upstream

| # | สิ่งที่ทำ | ผลที่คาด | ผลที่พบ | ผล |
|---|---|---|---|---|
| 1 | หยุด Dispatcher → ปกติ 5 + ด่วน 5 → เปิด | ด่วน 4 ใบแรกมาก่อน แล้วปกติ 1 ใบ สลับ 4 : 1 | `seq`: 1U 2U 3U 4U **5N** 6U 7N 8N 9N 10N | ✅ |
| 2 | `fail2` + `poison` | `fail2` → `OK` attempts 3 · `poison` → `ERROR` attempts 3 | `fail2 = OK attempts=3` · `poison = ERROR attempts=3` | ✅ |
| 3 | `admin1` เปิด `/telemetry` | 2 upstream `up` · `data-count` รวม = จำนวนคำตอบในล็อก | `telemetry-pending = 0` · 2 upstream `up` count 3 + 3 = 6 = จำนวนบรรทัดคำตอบในล็อก NGINX (500 × 5 + 200 × 1) ([ภาพ](evidence/exploration/ch4-telemetry.png)) | ✅ |
| 4 | หยุด Dispatcher → ส่ง 30 × 6 + 20 = 200 → ส่งอีก 1 | 429 พร้อม `Retry-After` และข้อความใน `submit-error` | 201 × 7 แล้ว **429** `Retry-After: 60` `{"rule":"G6"}` · หน้าเว็บแสดง "คิวงานปกติเต็ม … ลองใหม่ใน 60 วินาที" ([ภาพ](evidence/exploration/ch4-g6-429.png)) | ✅ |
| — | ชุดด่วน 1 ภาพขณะคิวปกติเต็ม (ตรวจเพิ่ม) | G6 จำกัดเฉพาะคิวปกติ → รับ | 201 (ชุดด่วนไม่ถูกจำกัดด้วย G6) | ✅ |

## ข้อสังเกต (ไม่ใช่ข้อบกพร่อง · ส่งต่อเป็น Test Case ใน D2)

1. **ขอบ G6 ต้องนับเฉพาะคิวปกติ** — ชุดด่วนผ่านได้แม้คิวปกติเต็ม จึงเพิ่ม TC ให้ยืนยันว่า P ไม่นับรายการด่วน
2. **`seq` ต้องตั้งครั้งเดียว** — `fail2` ลองซ้ำ 3 ครั้งใน worker เดิมโดย `seq` ไม่เปลี่ยน ควรมี TC ที่ผสม `fail2` กับลำดับ 4 : 1
3. **ข้อความ G6 บนหน้าเว็บบอกเวลาจาก `Retry-After`** — TC ควรตรวจทั้ง header และข้อความ ไม่ใช่แค่รหัส 429
