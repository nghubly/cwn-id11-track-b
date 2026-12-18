# TEST-REPORT · ShopSnap (D4)

| รายการ | ค่า |
|---|---|
| ระบบ | ป้าย `hw-11b-26wzgy` · `AI_MODE=mock` · `BUG_MODE=0` · ขึ้นด้วย 3 คำสั่ง (`cd hw/app` · `cp .env.example .env` · `docker compose up -d --build`) · รันใน container `multi-account` ที่พอร์ต 3431 (พอร์ต 3430 ของ container ถูกระบบอื่นใช้) |
| เครื่องมือ | Playwright · Chromium · worker เดียว · สคริปต์ [`e2e/shopsnap.spec.ts`](e2e/shopsnap.spec.ts) (สำเนาเดียวกับ `hw/app/e2e/`) · Python สำหรับ TC-AI/DASH: venv ที่มี Pillow + pytest (`PYTHON=…`) |
| แผน | [TEST-PLAN.md](TEST-PLAN.md) 91 TC (★ 22) หลังแก้ตาม [PLAN-REVIEW.md](PLAN-REVIEW.md) |
| รอบสุดท้าย | 2026-12-17 · 92 เทสต์ = 91 TC · **ผ่าน 91 / 91** · 9.0 นาที · ผลดิบ [`evidence/runs/final-bug0-results.json`](evidence/runs/final-bug0-results.json) |
| GIF | 91 ไฟล์ใน [`hw/evidence/gif/`](../evidence/gif/) · ทำด้วย [`tools/make_gifs.py`](tools/make_gifs.py) (วิดีโอทุกหน้าของเทสต์ + การ์ดผลท้ายเทสต์ · 10 fps · กว้าง 960 · ≤ 20 วินาที) · ใหญ่สุด 1.6 MB · รวม 54.1 MB |
| คำสั่ง | `E2E_VIDEO_DIR=/tmp/ss-video PLAYWRIGHT_JSON_OUTPUT_NAME=/tmp/r.json npx playwright test --reporter=line,json` → `python3 tools/make_gifs.py /tmp/ss-video ../evidence/gif` → `python3 tools/results_table.py /tmp/r.json --gif-dir ../evidence/gif` |

หมายเหตุ: TC-R1-7 และ TC-MOCK-3 มี 2 ไฟล์ จึงเป็น 2 เทสต์ที่ใช้รหัสเดียวกัน (ตาราง = ผลที่แย่กว่าของทั้งสอง · GIF = เทสต์แรก) · smoke 1 เทสต์ครอบ TC-AUTH-1..3 · เทสต์ "แอตทริบิวต์ result-row ครบ" เป็นข้อเสริมไม่มีรหัส TC

## ประวัติการรันและการจัดสาเหตุ

| รอบ | วันที่ | ขอบเขต | ผล | ข้อที่ไม่ผ่าน / ปัญหา | สาเหตุ | การแก้ |
|---|---|---|---|---|---|---|
| 0 | 12-16 | B14 (ทีม agent) | 86 / 86 | — | — | — |
| 1a | 12-16 | 14 เทสต์ใหม่/แก้ (`-g "D2\|TC-AUTH\|TC-R1-5"`) | 13 / 14 | TC-AI-2: `No module named pytest` | **สคริปต์ผิด** (เรียก `python3` ของระบบที่ไม่มี pytest) | ตัวแปร `PYTHON` ชี้ venv · ผ่าน 3/3 (`-g "TC-AI\|TC-DASH"`) |
| 1b | 12-16 | ทั้งชุด 92 เทสต์ + วิดีโอ | 92 / 92 | ได้ GIF 88 / 91: TC-NGX-3..5 ไม่มีวิดีโอ · TC-R1-7 / TC-MOCK-3 ทับกัน | **สคริปต์ผิด**: fixture วิดีโอทำงานเฉพาะเทสต์ที่ขอ `s` · ชื่อโฟลเดอร์ใช้ `testId` 6 ตัวแรกซึ่งเหมือนกันทั้งไฟล์ | fixture `s` เป็น `auto` (ทุกเทสต์ได้การ์ดผล) · ใช้ 6 ตัวท้ายของ `testId` |
| 1c | 12-17 | TC-NGX-3..5 แยก | 2 / 3 ไม่รัน · NGX-4 ไม่ผ่าน | TC-NGX-4 ต้องใช้แถวจาก TC-NGX-1 (กลุ่ม serial) | **สคริปต์ผิด** (วิธีรัน: เลือกรันข้อที่พึ่งข้อก่อนหน้า) | รันทั้งชุดแทน |
| 2 | 12-17 | ทั้งชุด + วิดีโอ | 91 / 92 | TC-AI-2: `Command failed: … pytest -q ai/` ไม่มีข้อความของ pytest | **สคริปต์ผิด** (ไม่เกิดซ้ำ: `pytest ai/` เดี่ยว 209/209 × 4 · `--repeat-each 3` 9/9) · สงสัยการใช้โฟลเดอร์ `/tmp/shopsnap-train-dryrun` ร่วมกับ TC-AI-1 | `run()` แนบท้าย stdout/stderr ใน error · TC-AI-1 ใช้ `--out-dir`/`--work-dir` ของตัวเองแล้วลบทิ้ง · TC-DASH-1 ตรวจว่าจุด train loss เพิ่มใน 10 วินาทีและใช้พอร์ต 8765 ตามแผน |
| 3 | 12-17 | ทั้งชุด `BUG_MODE=1` (D5) | 81 / 91 TC | TC-R1-5 · TC-R4-2 · TC-G6-2 · TC-EXP-2 (+ ข้าม G6-3..8) | **ตั้งใจ** (บั๊กลับ) | → [BUG-HUNT.md](BUG-HUNT.md) จับได้ 3/3 |
| **4** | 12-17 | ทั้งชุด 92 เทสต์ + วิดีโอ `BUG_MODE=0` | **92 / 92 = 91 / 91 TC** | — | — | — |

ไม่พบข้อที่ไม่ผ่านประเภท **เว็บผิด** หรือ **แผนผิด** ในทุกรอบ (สอดคล้องกับ D1 ที่ผลตรงคาด 16/16)

## Exit Criteria (TEST-PLAN ส่วน 5)

| ข้อ | เกณฑ์ | ผล | ผ่าน |
|---|---|---|---|
| EC-1 | ★ ผ่าน 22 / 22 | 22 / 22 | ✅ |
| EC-2 | ทั้งแผนผ่าน ≥ 95% · ไม่มี `เว็บผิด` ในกลุ่ม ★ | 91 / 91 (100%) | ✅ |
| EC-3 | ข้อไม่ผ่านจัดประเภทครบ 100% | 4 / 4 เหตุการณ์ (รอบ 1a · 1b · 1c · 2 = สคริปต์ผิด · รอบ 3 เป็นบั๊กที่ตั้งใจ) | ✅ |
| EC-4 | GIF ทุก TC · ไฟล์ละ ≤ 3 MB | 91 / 91 · ใหญ่สุด 1.6 MB | ✅ |
| EC-5 | `/api/health` 200 หลัง 3 คำสั่ง ≤ 600 วินาที | 73–75 วินาที (B14 ใน container · ตรวจซ้ำบน host 12-16) | ✅ |
| EC-6 | `BUG_MODE=1` จับได้ ≥ 2 / 3 | 3 / 3 → [BUG-HUNT.md](BUG-HUNT.md) | ✅ |

## ผลรายข้อ (รอบ 4)

| TC | ผล | วินาที | GIF | ข้อความแรกของ error |
|---|---|---|---|---|
| TC-AI-1 | ✅ ผ่าน | 4.1 | [GIF](../evidence/gif/TC-AI-1.gif) |  |
| TC-AI-2 | ✅ ผ่าน | 7.1 | [GIF](../evidence/gif/TC-AI-2.gif) |  |
| TC-AUTH-1 | ✅ ผ่าน | 5.2 | [GIF](../evidence/gif/TC-AUTH-1.gif) |  |
| TC-AUTH-2 | ✅ ผ่าน | 5.2 | [GIF](../evidence/gif/TC-AUTH-2.gif) |  |
| TC-AUTH-3 | ✅ ผ่าน | 5.2 | [GIF](../evidence/gif/TC-AUTH-3.gif) |  |
| TC-DASH-1 | ✅ ผ่าน | 5.4 | [GIF](../evidence/gif/TC-DASH-1.gif) |  |
| TC-EXP-1 | ✅ ผ่าน | 9.1 | [GIF](../evidence/gif/TC-EXP-1.gif) |  |
| TC-EXP-2 | ✅ ผ่าน | 4.5 | [GIF](../evidence/gif/TC-EXP-2.gif) |  |
| TC-G1-1 | ✅ ผ่าน | 7.5 | [GIF](../evidence/gif/TC-G1-1.gif) |  |
| TC-G1-2 | ✅ ผ่าน | 6.5 | [GIF](../evidence/gif/TC-G1-2.gif) |  |
| TC-G1-3 | ✅ ผ่าน | 7.2 | [GIF](../evidence/gif/TC-G1-3.gif) |  |
| TC-G1-4 | ✅ ผ่าน | 6.9 | [GIF](../evidence/gif/TC-G1-4.gif) |  |
| TC-G1-5 | ✅ ผ่าน | 7.6 | [GIF](../evidence/gif/TC-G1-5.gif) |  |
| TC-G2-1 | ✅ ผ่าน | 7.3 | [GIF](../evidence/gif/TC-G2-1.gif) |  |
| TC-G2-2 | ✅ ผ่าน | 7.1 | [GIF](../evidence/gif/TC-G2-2.gif) |  |
| TC-G2-3 | ✅ ผ่าน | 8.3 | [GIF](../evidence/gif/TC-G2-3.gif) |  |
| TC-G2-4 | ✅ ผ่าน | 6.5 | [GIF](../evidence/gif/TC-G2-4.gif) |  |
| TC-G2-5 | ✅ ผ่าน | 7.8 | [GIF](../evidence/gif/TC-G2-5.gif) |  |
| TC-G2-6 | ✅ ผ่าน | 7.4 | [GIF](../evidence/gif/TC-G2-6.gif) |  |
| TC-G3-1 | ✅ ผ่าน | 2.7 | [GIF](../evidence/gif/TC-G3-1.gif) |  |
| TC-G3-2 | ✅ ผ่าน | 2.8 | [GIF](../evidence/gif/TC-G3-2.gif) |  |
| TC-G3-3 | ✅ ผ่าน | 7.9 | [GIF](../evidence/gif/TC-G3-3.gif) |  |
| TC-G3-4 | ✅ ผ่าน | 2.7 | [GIF](../evidence/gif/TC-G3-4.gif) |  |
| TC-G4-1 | ✅ ผ่าน | 9.1 | [GIF](../evidence/gif/TC-G4-1.gif) |  |
| TC-G4-2 | ✅ ผ่าน | 6.9 | [GIF](../evidence/gif/TC-G4-2.gif) |  |
| TC-G4-3 | ✅ ผ่าน | 6.8 | [GIF](../evidence/gif/TC-G4-3.gif) |  |
| TC-G5-1 | ✅ ผ่าน | 8.6 | [GIF](../evidence/gif/TC-G5-1.gif) |  |
| TC-G5-5 | ✅ ผ่าน | 6.8 | [GIF](../evidence/gif/TC-G5-5.gif) |  |
| TC-G6-1 | ✅ ผ่าน | 5.9 | [GIF](../evidence/gif/TC-G6-1.gif) |  |
| TC-G6-2 | ✅ ผ่าน | 5.7 | [GIF](../evidence/gif/TC-G6-2.gif) |  |
| TC-G6-3 | ✅ ผ่าน | 7.6 | [GIF](../evidence/gif/TC-G6-3.gif) |  |
| TC-G6-4 | ✅ ผ่าน | 7.9 | [GIF](../evidence/gif/TC-G6-4.gif) |  |
| TC-G6-5 | ✅ ผ่าน | 7.6 | [GIF](../evidence/gif/TC-G6-5.gif) |  |
| TC-G6-6 | ✅ ผ่าน | 9.8 | [GIF](../evidence/gif/TC-G6-6.gif) |  |
| TC-G6-7 | ✅ ผ่าน | 2.8 | [GIF](../evidence/gif/TC-G6-7.gif) |  |
| TC-G6-8 | ✅ ผ่าน | 7.5 | [GIF](../evidence/gif/TC-G6-8.gif) |  |
| TC-G8-1 | ✅ ผ่าน | 12.2 | [GIF](../evidence/gif/TC-G8-1.gif) |  |
| TC-G8-2 | ✅ ผ่าน | 7.6 | [GIF](../evidence/gif/TC-G8-2.gif) |  |
| TC-G8-3 | ✅ ผ่าน | 7.6 | [GIF](../evidence/gif/TC-G8-3.gif) |  |
| TC-G8-4 | ✅ ผ่าน | 12.1 | [GIF](../evidence/gif/TC-G8-4.gif) |  |
| TC-G8-5 | ✅ ผ่าน | 11.2 | [GIF](../evidence/gif/TC-G8-5.gif) |  |
| TC-G9-1 | ✅ ผ่าน | 9.6 | [GIF](../evidence/gif/TC-G9-1.gif) |  |
| TC-G9-2 | ✅ ผ่าน | 9.6 | [GIF](../evidence/gif/TC-G9-2.gif) |  |
| TC-G9-3 | ✅ ผ่าน | 7.3 | [GIF](../evidence/gif/TC-G9-3.gif) |  |
| TC-G9-4 | ✅ ผ่าน | 7.5 | [GIF](../evidence/gif/TC-G9-4.gif) |  |
| TC-G9-5 | ✅ ผ่าน | 8.4 | [GIF](../evidence/gif/TC-G9-5.gif) |  |
| TC-G10-1 | ✅ ผ่าน | 11.1 | [GIF](../evidence/gif/TC-G10-1.gif) |  |
| TC-G10-2 | ✅ ผ่าน | 7.6 | [GIF](../evidence/gif/TC-G10-2.gif) |  |
| TC-G10-3 | ✅ ผ่าน | 13.2 | [GIF](../evidence/gif/TC-G10-3.gif) |  |
| TC-G11-1 | ✅ ผ่าน | 9.5 | [GIF](../evidence/gif/TC-G11-1.gif) |  |
| TC-G12-1 | ✅ ผ่าน | 5.3 | [GIF](../evidence/gif/TC-G12-1.gif) |  |
| TC-G12-2 | ✅ ผ่าน | 2.5 | [GIF](../evidence/gif/TC-G12-2.gif) |  |
| TC-G12-3 | ✅ ผ่าน | 8.4 | [GIF](../evidence/gif/TC-G12-3.gif) |  |
| TC-G12-4 | ✅ ผ่าน | 2.5 | [GIF](../evidence/gif/TC-G12-4.gif) |  |
| TC-G12-5 | ✅ ผ่าน | 2.1 | [GIF](../evidence/gif/TC-G12-5.gif) |  |
| TC-MOCK-1 | ✅ ผ่าน | 3.3 | [GIF](../evidence/gif/TC-MOCK-1.gif) |  |
| TC-MOCK-2 | ✅ ผ่าน | 3.4 | [GIF](../evidence/gif/TC-MOCK-2.gif) |  |
| TC-MOCK-3 | ✅ ผ่าน | 6.5 | [GIF](../evidence/gif/TC-MOCK-3.gif) |  |
| TC-MOCK-4 | ✅ ผ่าน | 3.4 | [GIF](../evidence/gif/TC-MOCK-4.gif) |  |
| TC-NGX-1 | ✅ ผ่าน | 7.6 | [GIF](../evidence/gif/TC-NGX-1.gif) |  |
| TC-NGX-2 | ✅ ผ่าน | 21.3 | [GIF](../evidence/gif/TC-NGX-2.gif) |  |
| TC-NGX-3 | ✅ ผ่าน | 2.1 | [GIF](../evidence/gif/TC-NGX-3.gif) |  |
| TC-NGX-4 | ✅ ผ่าน | 1.8 | [GIF](../evidence/gif/TC-NGX-4.gif) |  |
| TC-NGX-5 | ✅ ผ่าน | 2.3 | [GIF](../evidence/gif/TC-NGX-5.gif) |  |
| TC-PRI-1 | ✅ ผ่าน | 3.2 | [GIF](../evidence/gif/TC-PRI-1.gif) |  |
| TC-PRI-2 | ✅ ผ่าน | 3.4 | [GIF](../evidence/gif/TC-PRI-2.gif) |  |
| TC-PRI-3 | ✅ ผ่าน | 3.3 | [GIF](../evidence/gif/TC-PRI-3.gif) |  |
| TC-PRI-4 | ✅ ผ่าน | 3.2 | [GIF](../evidence/gif/TC-PRI-4.gif) |  |
| TC-R1-1 | ✅ ผ่าน | 3.2 | [GIF](../evidence/gif/TC-R1-1.gif) |  |
| TC-R1-2 | ✅ ผ่าน | 3.1 | [GIF](../evidence/gif/TC-R1-2.gif) |  |
| TC-R1-3 | ✅ ผ่าน | 3.2 | [GIF](../evidence/gif/TC-R1-3.gif) |  |
| TC-R1-4 | ✅ ผ่าน | 3.2 | [GIF](../evidence/gif/TC-R1-4.gif) |  |
| TC-R1-5 | ✅ ผ่าน | 3.2 | [GIF](../evidence/gif/TC-R1-5.gif) |  |
| TC-R1-6 | ✅ ผ่าน | 3.2 | [GIF](../evidence/gif/TC-R1-6.gif) |  |
| TC-R1-7 | ✅ ผ่าน | 7.1 | [GIF](../evidence/gif/TC-R1-7.gif) |  |
| TC-R2-1 | ✅ ผ่าน | 3.1 | [GIF](../evidence/gif/TC-R2-1.gif) |  |
| TC-R2-2 | ✅ ผ่าน | 3.2 | [GIF](../evidence/gif/TC-R2-2.gif) |  |
| TC-R2-3 | ✅ ผ่าน | 3.1 | [GIF](../evidence/gif/TC-R2-3.gif) |  |
| TC-R2-4 | ✅ ผ่าน | 3.2 | [GIF](../evidence/gif/TC-R2-4.gif) |  |
| TC-R2-5 | ✅ ผ่าน | 3.2 | [GIF](../evidence/gif/TC-R2-5.gif) |  |
| TC-R2-6 | ✅ ผ่าน | 3.1 | [GIF](../evidence/gif/TC-R2-6.gif) |  |
| TC-R2-7 | ✅ ผ่าน | 3.3 | [GIF](../evidence/gif/TC-R2-7.gif) |  |
| TC-R3-1 | ✅ ผ่าน | 3.2 | [GIF](../evidence/gif/TC-R3-1.gif) |  |
| TC-R3-2 | ✅ ผ่าน | 3.2 | [GIF](../evidence/gif/TC-R3-2.gif) |  |
| TC-R3-3 | ✅ ผ่าน | 3.1 | [GIF](../evidence/gif/TC-R3-3.gif) |  |
| TC-R3-4 | ✅ ผ่าน | 3.1 | [GIF](../evidence/gif/TC-R3-4.gif) |  |
| TC-R4-1 | ✅ ผ่าน | 3.1 | [GIF](../evidence/gif/TC-R4-1.gif) |  |
| TC-R4-2 | ✅ ผ่าน | 3.3 | [GIF](../evidence/gif/TC-R4-2.gif) |  |
| TC-R4-3 | ✅ ผ่าน | 3.1 | [GIF](../evidence/gif/TC-R4-3.gif) |  |
| TC-R4-4 | ✅ ผ่าน | 3.4 | [GIF](../evidence/gif/TC-R4-4.gif) |  |
| TC-SEC-1 | ✅ ผ่าน | 2.4 | [GIF](../evidence/gif/TC-SEC-1.gif) |  |

รวม 91 TC · ผ่าน 91 · ไม่ผ่าน 0 · ข้าม 0
