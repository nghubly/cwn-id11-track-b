# Secret Bugs (`BUG_MODE=1`) · ShopSnap (ข้อ 4 · แทร็ก B)

> [!CAUTION]
> เอกสารสำหรับ D5 (Bug Hunt) และ V17 · ชุดทดสอบใน D5 ต้องรันกับ `BUG_MODE=1` และสรุปผลใน `test/BUG-HUNT.md` **ก่อน** เปิดไฟล์นี้ · ห้ามมีคำใบ้ของบั๊กบนหน้าเว็บ ใน log หรือในคำตอบของ API

**กติกาที่เลือก:** R1 · R4 · G6 อยู่ในกลุ่ม R1–R4 และ G3–G6 ที่โจทย์กำหนด
- ทุกข้อผิดแบบ off-by-one ที่ค่าขอบพอดี
- สวิตช์อยู่ในไฟล์เดียว `web/lib/rules.ts`
- `BUG_MODE=0` หรือไม่ตั้ง → ถูกทุกข้อ

---

## ตาราง 3 บั๊ก

| # | กติกา | ค่าคงที่ใน `lib/rules.ts` | ถูก (`BUG_MODE=0`) | ผิด (`BUG_MODE=1`) | ค่าขอบที่ผิด · ค่าข้างเคียงที่ยังถูก | TC ที่จับได้ · ชุดตรวจผู้สอน |
|---|---|---|---|---|---|---|
| **BUG-01** | **R1** เส้น `conf_pct` = 80 | `R1_OK_MIN` | `conf_pct` ≥ 80 → `OK` | `conf_pct` ≥ 81 → `OK` (`80 + MODE`) | `kA_f80_d100` ควรเป็น `OK` แต่ได้ `WARN` · 79 (`WARN`) และ 81 (`OK`) ยังถูก | TC-R1-5 · **V2** |
| **BUG-02** | **R4** เส้น S = 50 | `R4_MIN_SIDE` | S < 50 → `INVALID` | S < 51 → `INVALID` (`50 + MODE`) | ภาพ 50 × 80 ควรเป็น `OK` แต่ได้ `INVALID` · 49 × 80 (`INVALID`) และ 51 × 80 (`OK`) ยังถูก | TC-R4-2 · **V5** |
| **BUG-03** | **G6** เพดาน 200 | `QUEUE_CAP` | รับเมื่อ P + n ≤ 200 | รับเมื่อ P + n ≤ 199 (`200 − MODE`) | P + n = 200 ควรรับ แต่ได้ 429 `Retry-After: 60` · 199 (รับ) และ 201 (429 `Retry-After: 60`) ยังถูก · `Retry-After` ยังคิดจาก 200 ตามสูตรเดิม | TC-G6-2 · **V11** |

## รูปแบบในโค้ด (`web/lib/rules.ts` ไฟล์เดียว)

```ts
const MODE: 0 | 1 = process.env.BUG_MODE?.trim() === '1' ? 1 : 0;

export const R1_OK_MIN = 80 + MODE;          // BUG-01: conf_pct = 80 ตกเป็น WARN
export const R1_WARN_MIN = 50;
export const R2_MIN_LEN = 20;
export const R2_MAX_LEN = 200;
export const R4_MIN_SIDE = 50 + MODE;        // BUG-02: ด้านสั้น 50 กลายเป็น INVALID
export const QUEUE_CAP = 200 - MODE;         // BUG-03: P + n = 200 ถูกปฏิเสธ (/api/batches อ่านค่านี้)
export const RETRY_AFTER_BASE = 200;         // สูตร Retry-After ใช้ 200 คงที่ ไม่ขึ้นกับ MODE
export const MAX_URGENT_BATCH = 5;           // G3 ไม่มีบั๊ก
export const MAX_URGENT_STREAK = 4;          // G4 ไม่มีบั๊ก
```

Dispatcher (`lib/dispatcher.ts`) และ `/api/batches` import ค่าจาก `lib/rules.ts` เท่านั้น ไม่มีตัวเลขเพดานซ้ำที่อื่น · ตรวจด้วย `grep -rnE "\b(50|80|200)\b" web/lib web/app` ใน review block

## ตรวจกับเกณฑ์

1. ครบ 3 กติกา ทั้งหมดอยู่ในกลุ่มที่อนุญาต: R1 · R4 · G6
2. ทุกข้อผิดเฉพาะที่ค่าขอบ · กรณีทั่วไปยังผ่าน V1 จึงไม่ทำให้ชุดทดสอบอื่นพังตาม
   - `kA_f90_d100` ที่ภาพ 60 × 80 ยังได้ `OK`
   - ชุดปกติที่คิวไม่เต็มยังรับ
3. ชุดตรวจผู้สอนจะไม่ผ่าน V2 · V5 · V11 (≥ 3 กติกา) → ผ่าน V17
4. D5 คาดว่าจับได้ 3/3 จาก TC-R1-5 · TC-R4-2 · TC-G6-2
