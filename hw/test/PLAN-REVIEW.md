# PLAN-REVIEW · ตรวจไขว้ Test Plan (D3)

| หัวข้อ | ค่า |
|---|---|
| ผู้ตรวจ | บัญชี `cyolo1` · Codex CLI (`codex`) · โมเดล `gpt-6-luna` effort high · คนละผู้ให้บริการกับผู้เขียนแผน (Claude) |
| คำสั่ง | `team.py run graph.json --workers cyolo1 --run-id shopsnap-d3-20261216` (node `D3-plan-review`) |
| หลักฐานการรัน | [`hw/agent-team/ledger.jsonl`](../agent-team/ledger.jsonl) บรรทัด `run_id = shopsnap-d3-20261216` · 2026-12-16 16:36:12–16:38:34 (+07) · 141 วินาที · input 625,210 token · output 6,563 token · status `ok` |
| ข้อมูลที่ส่งให้ตรวจ | TEST-PLAN · REQUIREMENTS · USER-STORIES · DESIGN · TEST-DATA · CHARTERS · EXPLORATION · โจทย์ · `e2e/shopsnap.spec.ts` (ไม่ส่ง BUGS-SECRET และไม่ส่งข้อมูล hidden eval) |
| ผลดิบ | [PLAN-REVIEW-codex.md](PLAN-REVIEW-codex.md) (ไม่แก้ไข) |

## ผลตามเกณฑ์ 4 ข้อ

| เกณฑ์ | ผลของ Codex | หลังแก้ |
|---|---|---|
| 1. ≥ 30 Test Case | ผ่าน (91) | ผ่าน (91) |
| 2. ครบ 22 กรณีขั้นต่ำ · ผลคาดถูก | ผ่าน (Codex คำนวณ R1 · G6 · G9/G10 ซ้ำแล้วตรง) | ผ่าน |
| 3. FR/กติกาทุกข้อมี TC ที่มีจริงใน E2E | **ไม่ผ่าน** (R-01) | ผ่าน: เพิ่มเทสต์ใน spec ครบทุกรหัสที่ Traceability อ้าง |
| 4. Exit Criteria เป็นตัวเลข | ผ่าน | ผ่าน |

## ข้อค้นพบและการแก้

| รหัส | ความรุนแรง | การแก้ | ตรวจซ้ำ |
|---|---|---|---|
| R-01 | สูง | เพิ่มเทสต์ใน `shopsnap.spec.ts`: TC-AUTH-1..3 (ใส่รหัสในชื่อ smoke) · TC-SEC-1 · TC-EXP-1 · TC-EXP-2 · TC-AI-1 (`train.py --dry-run --dry-run-steps 20`) · TC-AI-2 (`pytest ai/`) · TC-DASH-1 (`feed.py --dry-run`) · แถว FR-13 ใน Traceability ระบุรหัส TC ที่รันซ้ำกับ `BUG_MODE=1` และเกณฑ์ผ่าน · TC-G5-2..4 คงเป็นการตรวจเสริมระดับ unit ตามที่แผนแยกไว้ (ไม่นับใน 91 ข้อ) | 13/13 ผ่านใน container (`-g "D2\|TC-AUTH\|TC-R1-5"`) และ 3/3 ผ่าน (`-g "TC-AI\|TC-DASH"`) วันที่ 2026-12-16 |
| R-02 | กลาง | ชื่อเทสต์ใช้รหัสเดียวกับแผน: TC-R1-7a/b → TC-R1-7 · TC-MOCK-3a/b → TC-MOCK-3 (2 ไฟล์ = 2 เทสต์รหัสเดียวกัน ระบุไว้ในแผน) · TC-G11 → TC-G11-1 | `grep` ชื่อเทสต์ตรงกับตารางแผน |
| R-03 | กลาง | เพิ่ม "การเตรียมสภาพของ G6 ทุกข้อ" ในส่วน 3.4 (reset → pause → ส่งคิวจน P → ตรวจจำนวน → ส่งชุดทดสอบ → คืนสภาพ) | อ่านทวน |
| R-04 | กลาง | กรณีขอบ R/PRI/MOCK ตรวจค่าที่แสดงด้วย: หมวด · เพศ · สี · `conf_pct` · ขนาดภาพ (ฟังก์ชัน `expectedValues`) · แผนส่วน 3.1 ระบุค่าที่คาด | ผ่านใน D4 รอบสุดท้าย (32 เทสต์ของส่วน 2 ตรวจหมวด · conf · ขนาดภาพ) |
| R-05 | ต่ำ | ส่วน 2 ของแผนระบุ path จากรากของ repository และความสัมพันธ์ของ `hw/test/e2e/` กับ `hw/app/e2e/` · สคริปต์หา `hw/app/` เอง (หรือใช้ `APP_DIR`) | สคริปต์หา `hw/app/` ได้ทั้งจาก `hw/app/e2e/` และ `hw/test/e2e/` |

ทุกข้อค้นพบความรุนแรงสูงได้รับการแก้แล้ว และข้อระดับกลางกับต่ำก็แก้ครบทุกข้อ
