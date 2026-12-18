# Test Data · ShopSnap (ข้อ 4 · แทร็ก B)

**ป้ายเครื่อง:** `hw-11b-26wzgy` · **อ้างอิง:** [REQUIREMENTS.md](REQUIREMENTS.md) ส่วน 2 · [PROBLEM.md](PROBLEM.md) ส่วน 4 · 5 · 9
**จุดประสงค์:** ข้อมูลทดสอบที่รู้ผลล่วงหน้า ครบค่าขอบของ R1–R4 · G7 · โหมดจำลอง และ G1–G12 สำหรับ `AI_MODE=mock` · ใช้ทั้ง Playwright (ระยะ D) และ unit test ของ `lib/rules.ts` · `lib/answer.ts`

---

## 1. ชื่อไฟล์และภาพในโหมดจำลอง

กติกาของ mock อยู่ที่ [DESIGN.md ส่วน 7 ส่วนที่ 3](DESIGN.md#ส่วนที่-3--ตัวประมวลผลจำลองและ-api-ทดสอบ) ที่เดียว ได้แก่:
- regex ชื่อไฟล์ และค่าตั้งต้น `kA_f90_d100` เมื่อชื่อไม่ตรงหรือค่าเกินช่วง
- การสร้าง logprobs ที่ทำให้ `conf_pct` = `f` พอดี
- ค่าพิเศษ `fail2` · `poison`

**ภาพทดสอบ**
- สร้างด้วย `hw/test/fixtures/make_fixtures.py` (Pillow · สีพื้นต่างกันตาม hash ของชื่อ)
- ทุกไฟล์เป็น JPG **60 × 80** (กว้าง × สูง · ≈ 2 KB) ยกเว้นภาพของ R4 ที่ระบุขนาดเอง
- **R4 ขึ้นกับขนาดไฟล์จริงเท่านั้น** ชื่อไฟล์ไม่มีผล ภาพ R4 จึงต้องสร้างให้ได้ขนาดพิกเซลตรงตามตาราง แล้วตรวจด้วย `python -c "from PIL import Image; print(Image.open(p).size)"`

## 2. ค่าขอบของ R1–R4 · G7 · Mock (22 ข้อขั้นต่ำของโจทย์ + 8 ข้อเสริม)

| รหัส | กติกา · เส้น | ไฟล์ | ขนาดภาพ | `conf_pct` | L | สถานะที่คาด |
|---|---|---|---|---|---|---|
| **TC-R1-1** | R1 · เส้น 50 ต่ำกว่า | `kA_f49_d100.jpg` | 60 × 80 | 49 | 100 | `ALERT` |
| **TC-R1-2** | R1 · เส้น 50 เท่ากับ | `kA_f50_d100.jpg` | 60 × 80 | 50 | 100 | `WARN` |
| **TC-R1-3** | R1 · เส้น 50 สูงกว่า | `kA_f51_d100.jpg` | 60 × 80 | 51 | 100 | `WARN` |
| **TC-R1-4** | R1 · เส้น 80 ต่ำกว่า | `kA_f79_d100.jpg` | 60 × 80 | 79 | 100 | `WARN` |
| **TC-R1-5** | R1 · เส้น 80 เท่ากับ | `kA_f80_d100.jpg` | 60 × 80 | 80 | 100 | `OK` |
| **TC-R1-6** | R1 · เส้น 80 สูงกว่า | `kA_f81_d100.jpg` | 60 × 80 | 81 | 100 | `OK` |
| **TC-R2-1** | R2 · เส้น 20 ต่ำกว่า | `kA_f90_d19.jpg` | 60 × 80 | 90 | 19 | `WARN` |
| **TC-R2-2** | R2 · เส้น 20 เท่ากับ | `kA_f90_d20.jpg` | 60 × 80 | 90 | 20 | `OK` |
| **TC-R2-3** | R2 · เส้น 20 สูงกว่า | `kA_f90_d21.jpg` | 60 × 80 | 90 | 21 | `OK` |
| **TC-R2-4** | R2 · เส้น 200 ต่ำกว่า | `kA_f90_d199.jpg` | 60 × 80 | 90 | 199 | `OK` |
| **TC-R2-5** | R2 · เส้น 200 เท่ากับ | `kA_f90_d200.jpg` | 60 × 80 | 90 | 200 | `OK` |
| **TC-R2-6** | R2 · เส้น 200 สูงกว่า | `kA_f90_d201.jpg` | 60 × 80 | 90 | 201 | `WARN` |
| **TC-R3-1** | R3 · Personal Care | `kP_f90_d100.jpg` | 60 × 80 | 90 | 100 | `WARN` |
| **TC-R3-2** | R3 · Apparel | `kA_f90_d100.jpg` | 60 × 80 | 90 | 100 | `OK` |
| **TC-R3-3** | R3 · Accessories | `kC_f90_d100.jpg` | 60 × 80 | 90 | 100 | `OK` |
| **TC-R3-4** | R3 · Footwear | `kF_f90_d100.jpg` | 60 × 80 | 90 | 100 | `OK` |
| **TC-R4-1** | R4 · เส้น 50 ต่ำกว่า | `kA_f90_d100_w49.jpg` | **49 × 80** | 90 | 100 | `INVALID` |
| **TC-R4-2** | R4 · เส้น 50 เท่ากับ | `kA_f90_d100_w50.jpg` | **50 × 80** | 90 | 100 | `OK` |
| **TC-R4-3** | R4 · เส้น 50 สูงกว่า | `kA_f90_d100_w51.jpg` | **51 × 80** | 90 | 100 | `OK` |
| **TC-PRI-1** | G7 · R1 `ALERT` + R3 `WARN` | `kP_f40_d100.jpg` | 60 × 80 | 40 | 100 | `ALERT` |
| **TC-PRI-2** | G7 · R4 + R1 `ALERT` | `kA_f40_d100_w49.jpg` | **49 × 80** | 40 | 100 | `INVALID` |
| **TC-MOCK-1** | ชื่อไม่ตรงรูปแบบ | `shirt.jpg` | 60 × 80 | 90 | 100 | `OK` (ค่าตั้งต้น `kA_f90_d100`) |
| TC-R4-4 | R4 · ด้านสั้นเป็นความสูง | `kA_f90_d100_h49.jpg` | **80 × 49** | 90 | 100 | `INVALID` |
| TC-R1-7 | R1 · ค่าสุดขอบ | `kA_f0_d100.jpg` · `kA_f100_d100.jpg` | 60 × 80 | 0 · 100 | 100 | `ALERT` · `OK` |
| TC-R2-7 | R2 · คำบรรยายว่าง | `kA_f90_d0.jpg` | 60 × 80 | 90 | 0 | `WARN` |
| TC-PRI-3 | G7 · R2 + R3 (`WARN` ทั้งคู่) | `kP_f90_d19.jpg` | 60 × 80 | 90 | 19 | `WARN` |
| TC-PRI-4 | G7 · R1 `WARN` + R2 + R3 | `kP_f60_d250.jpg` | 60 × 80 | 60 | 250 | `WARN` |
| TC-MOCK-2 | ข้อความต่อท้าย | `kC_f85_d30_a.jpg` | 60 × 80 | 85 | 30 | `OK` |
| TC-MOCK-3 | ค่าเกินช่วง | `kA_f101_d100.jpg` · `kA_f90_d2001.jpg` | 60 × 80 | 90 | 100 | `OK` (ค่าตั้งต้น) |
| TC-MOCK-4 | PNG ผ่านเส้นทางเดียวกัน | `kP_f90_d100.png` | 60 × 80 | 90 | 100 | `WARN` |

## 3. ตัวอย่าง `raw` → `answer` (unit test ของ `lib/answer.ts` และ `ai/eval/answer.py`)

| รหัส | `raw.text` | logprob ของ token ในค่า `category` | `answer` ที่คาด |
|---|---|---|---|
| TC-ANS-1 | `{"category": "Apparel", "gender": "Men", "colour": "Navy Blue", "description": "Navy blue men's round neck cotton T-shirt."}` | `["App" −0.02, "arel" −0.01]` | `Apparel · Men · Navy Blue · conf_pct 97 (⌊e^−0.03 × 100⌋ = ⌊97.04⌋) · desc_len 42` |
| TC-ANS-2 | `{"category": "Personal Care", "gender": "Women", "colour": "Pink", "description": "Pink lipstick"}` | `[" Personal" −0.30, " Care" −0.18]` | `conf_pct 61 (⌊e^−0.48 × 100⌋ = ⌊61.88⌋) · desc_len 13` |
| TC-ANS-3 | `{"category": "Footwear", "gender": "Men"}` | — | `null` (ขาด `colour` · `description`) → ไม่สำเร็จตาม G5 |
| TC-ANS-4 | `Sorry, I cannot label this image.` | — | `null` (ไม่ใช่ JSON) |
| TC-ANS-5 | ค่า `category` = `"  Apparel  "` · `description` = `"  abc  "` | `[−0.0]` | `category Apparel` (trim) · `conf_pct 100` · `desc_len 3` |

ค่าคาดใน TC-ANS-1 · TC-ANS-2 คำนวณซ้ำด้วยสคริปต์ก่อนใช้เป็นเกณฑ์ใน unit test

## 4. กติกากลาง G1–G12

### G1 · ขนาดชุด (ไฟล์ `kA_f90_d100_<i>.jpg`)

| รหัส | จำนวน | ผล |
|---|---|---|
| TC-G1-1 | 0 | ปฏิเสธ · `submit-error` |
| TC-G1-2 | 1 | รับ |
| TC-G1-3 | 29 | รับ |
| TC-G1-4 | 30 | รับ · ได้สถานะสุดท้ายครบภายใน 60 วินาที |
| TC-G1-5 | 31 | ปฏิเสธทั้งชุด · ไม่มีแถวใหม่ใน `/results` |

### G2 · ชนิดและขนาด
JPG ขนาดตรงไบต์สร้างโดยต่อไบต์ `0x00` หลัง EOI (`FFD9`) ของภาพ 60 × 80 จนครบ (ถอดรหัสได้ปกติ) · ตรวจด้วย `stat -c %s`

| รหัส | ไฟล์ | ไบต์ | ผล |
|---|---|---|---|
| TC-G2-1 | `kA_f90_d100_m1.jpg` | 5,242,879 | รับ |
| TC-G2-2 | `kA_f90_d100_eq.jpg` | 5,242,880 | รับ |
| TC-G2-3 | `kA_f90_d100_p1.jpg` + ไฟล์ดีอีก 2 ไฟล์ | 5,242,881 | ปฏิเสธทั้งชุด (3 ไฟล์ไม่ถูกบันทึก) |
| TC-G2-4 | `kA_f90_d100.png` | ≈ 1 KB | รับ |
| TC-G2-5 | `kA_f90_d100.gif` | ≈ 1 KB | ปฏิเสธ |
| TC-G2-6 | `fake.jpg` (ข้อความธรรมดาแต่นามสกุล .jpg) | 20 | ปฏิเสธ (magic bytes ไม่ตรง) |

### G3 · ชุดด่วน (ติ๊ก `submit-urgent`)

| รหัส | จำนวน | ผล |
|---|---|---|
| TC-G3-1 | 4 | รับ · `data-urgent="true"` |
| TC-G3-2 | 5 | รับ · `data-urgent="true"` |
| TC-G3-3 | 6 | ปฏิเสธทั้งชุด |
| TC-G3-4 | ไม่ติ๊ก 6 รูป | รับ · `data-urgent="false"` |

### G4 · ลำดับ 4 : 1 (ตรงกับ V9)

| รหัส | ขั้นตอน | ผลที่คาดจาก `data-seq` |
|---|---|---|
| TC-G4-1 | reset → หยุด Dispatcher → `staff1` ส่งปกติ 10 (`kA_f90_d100_n01..10`) → `staff2` ส่งด่วน 5 (`kA_f90_d100_ua1..5`) → `staff1` ส่งด่วน 5 (`kA_f90_d100_ub1..5`) → เปิด Dispatcher | เรียงตาม `data-seq` ได้ `U U U U N U U U U N U U N N N N N N N N` (U = ด่วน · N = ปกติ) · ด่วนติดกันไม่เกิน 4 · ด่วนทุกรูป `seq` < ปกติรูปที่ 3 · ในกลุ่มเดียวกันเรียงตามเวลาที่รับ |
| TC-G4-2 | หยุด → ส่งด่วน 5 + 5 อย่างเดียว → เปิด | ด่วน 10 รูป `seq` 1–10 ติดกัน (ไม่มีปกติรอ) |
| TC-G4-3 | หยุด → ส่งปกติ 3 รูปในชุดเดียว (`kA_f90_d100_1..3`) → เปิด | `seq` 1–3 ตามลำดับไฟล์ในชุด (`recv_no`) |

### G5 · ลองซ้ำ

| รหัส | ไฟล์ / วิธี | ผล |
|---|---|---|
| TC-G5-1 | ชุด 3 รูป: `kA_f90_d100_fail2.jpg` · `kA_f90_d100_poison.jpg` · `kA_f90_d100.jpg` | `fail2` → `OK` `data-attempts="3"` · `poison` → `ERROR` `data-attempts="3"` · รูปปกติ → `OK` `data-attempts="1"` |
| TC-G5-2 | unit test ของ Dispatcher: upstream ปลอมตอบ 500 ครั้งเดียวแล้ว 200 | ได้ผลปกติ `attempts = 2` |
| TC-G5-3 | unit test ด้วยเวลาปลอม: ตอบ 200 ที่ 59 · 60 · 61 วินาที | สำเร็จ · สำเร็จ · ไม่สำเร็จ |
| TC-G5-4 | unit test: upstream ตอบ 200 แต่ `content` ไม่ใช่ JSON ทั้ง 3 ครั้ง | `ERROR` · `attempts = 3` |
| TC-G5-5 | `poison` แล้วส่งรูปเดิมใหม่ (ชื่อเปลี่ยนเป็น `kA_f90_d100.jpg`) | รายการใหม่ได้ `OK` · รายการเก่ายังเป็น `ERROR` |

### G6 · เพดาน 200 (หยุด Dispatcher ก่อน · ไฟล์ `kA_f90_d100_q<i>.jpg`)

| รหัส | สภาพคิว | ส่ง | ผล |
|---|---|---|---|
| TC-G6-1 | P = 170 | ปกติ 29 (P + n = 199) | 201 รับ |
| TC-G6-2 | P = 170 | ปกติ 30 (200) | 201 รับ |
| TC-G6-3 | P = 200 | ปกติ 1 (201) | 429 · `Retry-After: 60` · ไม่บันทึก |
| TC-G6-4 | P = 200 | ปกติ 8 (208) | 429 · `Retry-After: 60` |
| TC-G6-5 | P = 200 | ปกติ 9 (209) | 429 · `Retry-After: 120` |
| TC-G6-6 | P = 190 | ปกติ 27 (217) | 429 · `Retry-After: 180` |
| TC-G6-7 | P = 200 | ด่วน 5 | 201 รับ |
| TC-G6-8 | P = 200 + ด่วนค้าง 5 | ปกติ 1 (ด่วนไม่นับ) | 429 · `Retry-After: 60` |

### G7 · ลำดับสถานะ → TC-PRI-1 ถึง TC-PRI-4 ในส่วน 2

### G8 · การแก้ผล (`reviewer1` แก้รายการ `kA_f90_d100.jpg` จาก `OK` เป็น `WARN`)

| รหัส | เหตุผล | code point หลัง trim | ผล |
|---|---|---|---|
| TC-G8-1 | `หมวดผิด12` | 9 | ปฏิเสธ · `override-error` |
| TC-G8-2 | `หมวดผิด123` | 10 | รับ · `data-status="WARN"` · `data-original-status="OK"` |
| TC-G8-3 | `หมวดผิด1234` | 11 | รับ |
| TC-G8-4 | `"   abcdefghi   "` | 9 | ปฏิเสธ (ช่องว่างหัวท้ายไม่นับ) |
| TC-G8-5 | `staff1` / `admin1` | — | ไม่เห็น `override-open` · `POST /api/items/{id}/override` → 403 |

`หมวดผิด` = ห · ม · ว · ด · ผ · ิ · ด = 7 code point (สระและวรรณยุกต์นับตัวละ 1) · นับซ้ำด้วย `[...s.trim()].length` ก่อนใช้

### G9 · G10 · อัตราปกติและสีแดง

ส่งในวันเดียวกันในหน่วย `U1` · ไฟล์ที่ใช้ต่อสถานะ:
- `OK` = `kA_f90_d100`
- `WARN` = `kA_f60_d100`
- `ALERT` = `kA_f40_d100`
- `INVALID` = `kA_f90_d100_w49` (ภาพ 49 × 80)
- `ERROR` = `poison`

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

สูตรจำนวนเต็ม `rate10 = ⌊(2000 × OK + D) ÷ (2 × D)⌋` คำนวณด้วยสคริปต์แล้ว:

| OK / D | `rate10` |
|---|---|
| 125/167 | 749 |
| 3/4 | 750 |
| 127/169 | 751 |
| 2/3 | 667 |
| 1/16 | 63 |
| 7/10 | 700 |

125/167 และ 127/169 เป็นคู่ที่ D เล็กที่สุดที่ปัดได้ 74.9 และ 75.1

### G11 · CSV (หลัง TC-G9-2 ใน `U1` · `U2` ไม่มีรายการ)

```csv
date,unit,total,ok,warn,alert,invalid,error,ok_rate
2026-12-17,U1,13,7,2,1,2,1,70.0
2026-12-17,U2,0,0,0,0,0,0,NA
```

### G12 · สิทธิ์

| รหัส | ผู้ใช้ | การกระทำ | ผล |
|---|---|---|---|
| TC-G12-1 | `staff2` | เปิด `/results` หลัง `staff1` ส่ง 3 รูป | ไม่มีแถว `data-unit="U1"` |
| TC-G12-2 | `reviewer1` | เปิด `/results` | เห็นทั้ง `U1` และ `U2` |
| TC-G12-3 | `admin1` | เปิด `/submit` · `POST /api/batches` · `POST /api/items/{id}/override` · `/report` | 403 หรือกลับ `/login` ทุกข้อ |
| TC-G12-4 | `staff1` | เปิด `/telemetry` · `/report` | 403 หรือกลับ `/login` |
| TC-G12-5 | ยังไม่เข้าสู่ระบบ | เปิด `/results` · เรียก `GET /api/items` | กลับ `/login` · 401 |

---

## 5. NGINX จำลองและ Failover

| รหัส | ขั้นตอน | ผล |
|---|---|---|
| TC-NGX-1 | ส่ง 30 รูป `kA_f90_d100_<i>` | `upstream-row` 2 แถว `data-count` > 0 ทั้งคู่ · `hw/app/logs/nginx_access.log` มี 2 ที่อยู่ upstream และป้าย `hw-11b-26wzgy` (V15) |
| TC-NGX-2 | `docker compose stop mock-ai-1` → รอ 10 วินาที → ส่ง 20 รูป | ครบ 20 ไม่มี `ERROR` · `upstream-row` ของ mock-ai-1 `data-state="down"` (V16) |
| TC-NGX-3 | `docker compose exec web curl -s -o /dev/null -w "%{http_code}" -X POST http://nginx:8080/v1/chat/completions` (ไม่ใส่ `Authorization`) | 401 |
| TC-NGX-4 | `X-Request-Id` ใน `data-request-id` | ตรงกับคอลัมน์แรกในล็อกแบบ 1 : 1 |
| TC-NGX-5 | ยิง `stream: true` ผ่าน NGINX จำลอง | ได้ chunk ทยอยมา (ไม่ถูก buffer) จบด้วย `[DONE]` และมี `usage.completion_tokens` (ใช้ซ้อม `loadgen`) |

## 6. ข้อมูลสำหรับ AI (ระยะ M · C)

| ชุด | ที่มา | ใช้ทำอะไร | ห้าม |
|---|---|---|---|
| ชุดเทรน | `ashraq/fashion-product-images-small` แถว 1,000–8,999 (8,000 รูป) | เทรน LoRA · สร้าง `labels.json` | — |
| Validation | แถว 9,000–9,999 (1,000 รูป) | เลือก checkpoint · `val_predictions.jsonl` · `val-log.csv` | — |
| แถวอื่น | แถว 0–999 และ ≥ 10,000 | **ไม่ใช้เลย** (ไม่อยู่ใน `split.json`) | เทรน · เลือก checkpoint · ปรับ prompt |
| ชุดวัดผลลับ | 200 รูป 60 × 80 จากผู้สอนวัน T0 (`results/quality/manifest.csv`) | `predictions.jsonl` · `baseline_predictions.jsonl` · รูปที่ยิงใน loadgen | ใช้เทรนหรือเลือกค่า · ส่งออกนอกเครื่องที่เช่า |
| ตัวอย่างคำนวณ `acc_mean` | PROBLEM.md ส่วน 6 (4 ชิ้น) | unit test ของ `ai/eval/metrics.py` | — |

**unit test ของ `metrics.py`**
- ตัวอย่าง 4 ชิ้นในโจทย์ต้องได้ `acc_category = 75.0` · `acc_gender = 75.0` · `acc_colour = 50.0` · `acc_mean = 66.7`
- บรรทัดที่ `answer` เป็น `null` ต้องนับว่าผิดทุกช่อง
- การเทียบต้องไม่สนตัวพิมพ์: `"navy blue"` ตรงกับ `"Navy Blue"`
