# BUG-HUNT · ShopSnap (D5)

| หัวข้อ | ค่า |
|---|---|
| ระบบ | ป้าย `hw-11b-26wzgy` · `AI_MODE=mock` · **`BUG_MODE=1`** (ตั้งเฉพาะบริการ `web`: `BUG_MODE=1 docker compose up -d --force-recreate web` · ตรวจด้วย `docker compose exec web printenv BUG_MODE` → `1`) |
| ชุดทดสอบ | ชุดเดียวกับ D4 ไม่แก้สักบรรทัด: [`e2e/shopsnap.spec.ts`](e2e/shopsnap.spec.ts) · 92 เทสต์ = 91 TC · Playwright · Chromium · worker เดียว |
| วันเวลา | 2026-12-17 · รอบ `BUG_MODE=1` จบ 15:17 (+07) · 9.1 นาที |
| ลำดับ | รันชุดทดสอบก่อน แล้วสรุปตารางด้านล่างจากผลการรันเท่านั้น จากนั้นจึงเปิด `docs/BUGS-SECRET.md` (15:20) เพื่อเทียบในส่วนสุดท้าย |
| ผลดิบ | [`evidence/bughunt/bug1-results.json`](evidence/bughunt/bug1-results.json) · ตารางรายข้อ [`evidence/bughunt/bug1-table.md`](evidence/bughunt/bug1-table.md) |

> หมายเหตุความโปร่งใส: `BUGS-SECRET.md` เขียนโดยผู้สอบเองในระยะ A (ตามขั้นตอนของโจทย์) · ชุดทดสอบใน D2–D4 สร้างจาก TEST-DATA และ REQUIREMENTS ไม่ได้อ้างไฟล์นั้น และไม่ได้ส่งไฟล์นั้นให้ agent หรือ Codex

## ผลรวม

| รอบ | ผ่าน | ไม่ผ่าน | ข้าม | เวลา |
|---|---|---|---|---|
| `BUG_MODE=0` (D4 รอบสุดท้าย) | 91 / 91 TC | 0 | 0 | ดู [TEST-REPORT.md](TEST-REPORT.md) |
| **`BUG_MODE=1`** | **81 TC** | **4 TC** | 6 TC | 9.1 นาที |

ข้าม 6 ข้อ (TC-G6-3 ถึง TC-G6-8) เพราะกลุ่ม G6 ตั้ง `describe.configure({ mode: 'serial' })` (สร้างคิวต่อเนื่องกัน) เมื่อ TC-G6-2 ไม่ผ่าน Playwright จึงข้ามข้อที่เหลือของกลุ่ม ไม่ใช่ผลของบั๊กโดยตรง

## ข้อที่ไม่ผ่าน → กติกาที่ผิด (สรุปจากผลการรันก่อนเปิด BUGS-SECRET)

| TC | ผลคาด (`BUG_MODE=0` ผ่าน) | ผลจริงเมื่อ `BUG_MODE=1` | กติกาที่ผิด | ข้อข้างเคียงที่ยังผ่าน (ชี้ว่าผิดที่ค่าขอบพอดี) | หลักฐาน |
|---|---|---|---|---|---|
| TC-R1-5 | `kA_f80_d100` → `OK` | `data-status="WARN"` | **R1** เส้น conf = 80 | TC-R1-4 (79 → WARN) · TC-R1-6 (81 → OK) ผ่าน | [GIF](evidence/bughunt/TC-R1-5.gif) |
| TC-R4-2 | ภาพ 50 × 80 → `OK` | `data-status="INVALID"` | **R4** เส้นด้านสั้น = 50 | TC-R4-1 (49 → INVALID) · TC-R4-3 (51 → OK) ผ่าน | [GIF](evidence/bughunt/TC-R4-2.gif) |
| TC-G6-2 | P = 170 + ปกติ 30 (รวม 200) → 201 | 429 | **G6** เพดานคิวปกติ 200 | TC-G6-1 (P + n = 199 → 201) ผ่าน | [GIF](evidence/bughunt/TC-G6-2.gif) |
| TC-EXP-2 | เติมคิวปกติจนครบ 200 (ชุดสุดท้าย 20 รูป) → 201 | 429 ที่ชุดที่ทำให้ครบ 200 | **G6** (กติกาเดียวกับ TC-G6-2) | — | [GIF](evidence/bughunt/TC-EXP-2.gif) |

**จับได้ 3 กติกา: R1 · R4 · G6** · ทุกข้ออยู่ในกลุ่มที่โจทย์กำหนด (R1–R4 · G3–G6) · กติกาอื่นทั้งหมด (R2 · R3 · G1–G5 · G7–G12 · NGX · AI · DASH) ผ่านเหมือนรอบ `BUG_MODE=0`

## เทียบกับ BUGS-SECRET (เปิดหลังสรุปข้างบน)

| บั๊ก | กติกา | TC ที่ BUGS-SECRET คาดว่าจับได้ | จับได้จริง | ตรง |
|---|---|---|---|---|
| BUG-01 | R1 (`R1_OK_MIN = 80 + MODE`) | TC-R1-5 | TC-R1-5 | ✅ |
| BUG-02 | R4 (`R4_MIN_SIDE = 50 + MODE`) | TC-R4-2 | TC-R4-2 | ✅ |
| BUG-03 | G6 (`QUEUE_CAP = 200 - MODE`) | TC-G6-2 | TC-G6-2 · TC-EXP-2 | ✅ |

**สรุป: จับได้ 3 / 3** (Exit Criteria EC-6 ต้อง ≥ 2 / 3 → ผ่าน) · ไม่มีข้อที่ไม่ผ่านโดยไม่เกี่ยวกับบั๊ก (false positive = 0)

## วิธีรันซ้ำ

```sh
cd hw/app && cp .env.example .env
BUG_MODE=1 docker compose up -d --build            # หรือเฉพาะ web: --force-recreate web
cd ../test/e2e && npm i && npx playwright install chromium
E2E_VIDEO_DIR=/tmp/ss-video-bug1 PLAYWRIGHT_JSON_OUTPUT_NAME=/tmp/bug1.json npx playwright test --reporter=line,json
python3 ../tools/results_table.py /tmp/bug1.json --gif-dir evidence/bughunt
cd ../../app && docker compose up -d --force-recreate web   # กลับเป็น BUG_MODE=0 ตาม .env
```
