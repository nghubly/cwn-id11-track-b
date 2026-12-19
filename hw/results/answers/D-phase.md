# คำตอบของ AI · ระยะ D (D1–D5)

**เครื่องมือ:** Claude Code (Opus 5.5) · `playwright-cli` · Playwright Test · **วันที่:** 2026-12-16 – 17 · **พรอมต์:** ดู [`../../PROMPTS.md`](../../PROMPTS.md) หัวข้อ D1–D5

## ไฟล์ที่ AI สร้าง

| ขั้น | ไฟล์ | สรุป |
|---|---|---|
| D1 | [`test/CHARTERS.md`](../../test/CHARTERS.md) · [`test/EXPLORATION.md`](../../test/EXPLORATION.md) | Charter 4 ใบ · 16 ผลที่คาด เขียนก่อนผลที่พบทุกแถว · ตรง 16 · ข้อสังเกต 3 ข้อส่งต่อเป็น TC ใน D2 |
| D2 | [`test/TEST-PLAN.md`](../../test/TEST-PLAN.md) · [`test/PLAN-REVIEW.md`](../../test/PLAN-REVIEW.md) | 91 Test Case (★ ขั้นต่ำ 22 + G1–G12 · R1–R4 · NGX · AI · DASH) · Exit Criteria |
| D3–D4 | [`app/e2e/`](../../app/e2e/) · [`test/TEST-REPORT.md`](../../test/TEST-REPORT.md) · `evidence/gif/` | รอบสุดท้าย **ผ่าน 91 / 91** (9.0 นาที) · GIF 91 ไฟล์ รวม 54.1 MB |
| D5 | [`test/BUG-HUNT.md`](../../test/BUG-HUNT.md) | `BUG_MODE=1`: ผ่าน 81 · ไม่ผ่าน 4 · ข้าม 6 → **จับได้ 3 กติกา (R1 · R4 · G6)** ตรงกับ BUGS-SECRET ทั้ง 3 ข้อ |

## การตัดสินใจหลักที่ AI เสนอ

1. **จัดสาเหตุทุกข้อที่ไม่ผ่าน** เป็น `เว็บผิด` · `แผนผิด` · `สคริปต์ผิด` ก่อนแก้ · ทุกข้อที่ไม่ผ่านระหว่างทางเป็น `สคริปต์ผิด` (วิธีรันหรือสภาพแวดล้อม) ไม่มี `เว็บผิด` ค้าง
2. **สรุปกติกาที่ผิดใน BUG-HUNT จากผลการรันก่อนเปิด BUGS-SECRET.md** แล้วจึงเทียบ · ข้อที่ข้าม 6 ข้อของ G6 เกิดจากกลุ่ม serial ไม่ใช่บั๊ก
3. **ทดสอบผ่านหน้าเว็บด้วย `data-testid` ตามสเปกกลาง** เพื่อให้ชุดตรวจของผู้สอนใช้ selector ชุดเดียวกัน
