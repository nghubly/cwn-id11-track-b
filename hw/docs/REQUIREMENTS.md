# Software Requirements Specification · ShopSnap (ข้อ 4 · แทร็ก B)

**ระบบ:** ShopSnap — ติดป้ายหมวดหมู่ · เพศ · สี และเขียนคำบรรยายจากรูปสินค้า แล้วแปลงเป็นสถานะ
**แทร็ก:** B (`Qwen/Qwen3-VL-2B-Instruct` + LoRA · vLLM 1 replica ต่อ GPU · NGINX `least_conn` บน 1 โหนด × 2 GPU)
**เลขผู้สอบ:** 11 · **ป้ายเครื่อง (`tag`):** `hw-11b-26wzgy` · **SEED:** `3029170927` (= `int(sha256("26wzgy4vof17")[:8], 16)`)
**อ้างอิง:** [USER-STORIES.md](USER-STORIES.md) · [PROBLEM.md](PROBLEM.md) · README.md ของโจทย์กลาง

---

## 1. Functional Requirements (FR)

| รหัส | ชื่อ | รายละเอียด |
|---|---|---|
| **FR-01** | เข้าสู่ระบบ | หน้า `/login` และ `POST /api/auth/login` · `POST /api/auth/logout` · `GET /api/auth/me` · session cookie `HttpOnly` · รหัสผิดแสดง `login-error` · หลังเข้าสู่ระบบพาไปหน้าตามบทบาท (ผู้ส่งงาน `/submit` · ผู้ตรวจทาน `/results` · ผู้ดูแลระบบ `/telemetry`) |
| **FR-02** | ส่งรูปเป็นชุด | `/submit` และ `POST /api/batches` (multipart: `files[]`, `urgent`) · ตรวจ G1 · G2 · G3 · G6 ในธุรกรรมเดียว ผิดข้อใดปฏิเสธทั้งชุด ไม่บันทึกแถวใด แสดงเหตุผลใน `submit-error` · G6 ตอบ HTTP 429 พร้อม `Retry-After` · อ่านความกว้าง × สูงของภาพจาก header ของไฟล์จริง (JPEG SOF · PNG IHDR) เก็บใน `items.width` · `items.height` |
| **FR-03** | Outbox ใน PostgreSQL | ชุดที่ผ่านบันทึก 1 แถวต่อ 1 รูปในตาราง `items` สถานะ `QUEUED` · `attempts = 0` · `seq = NULL` · `urgent` · `unit` ของผู้ส่ง · `recv_no` (ลำดับที่รับ) · `created_at` (UTC ใช้แปลงเป็นวันที่ตาม Asia/Bangkok) · ไฟล์ภาพเก็บใน volume |
| **FR-04** | Dispatcher | หยิบรายการจาก Outbox ตาม G4 (`FOR UPDATE SKIP LOCKED` ใต้ lock ของ `dispatch_state`) · กำหนด `seq` ครั้งแรกที่หยิบ · ส่ง `POST {AI_BASE_URL}/v1/chat/completions` (รูปแบบ OpenAI · ภาพเป็น base64 data URL · `temperature 0` · `max_tokens 160` · `logprobs true` · `top_logprobs 1`) พร้อม `Authorization: Bearer <AI_API_KEY>` · บันทึก `X-Request-Id` และ `X-Upstream` จากคำตอบ · ลองซ้ำตาม G5 · หยุด/เปิดได้ด้วย `POST /api/test/dispatcher` |
| **FR-05** | แปลงผลของโมเดลเป็นสถานะ | จาก `choices[0]` ได้ `raw` = `text` · `logprobs` (เฉพาะ token ที่ประกอบเป็นค่าของ `category`) · `completion_tokens` → `answer` = `category` · `gender` · `colour` (trim) · `conf_pct = ⌊exp(Σ logprob) × 100⌋` · `desc_len` (code point ของ `description` หลัง trim) → สถานะตาม R1–R4 + G7 ด้วยโมดูลกติกาเดียว (`web/lib/rules.ts`) ใช้ทั้งโหมดจำลองและโหมด GPU · JSON แปลงไม่ได้หรือขาดช่อง = ไม่สำเร็จตาม G5 |
| **FR-06** | หน้าแสดงผล `/results` | ทุกรายการที่มีสิทธิ์เห็นในหน้าเดียว (≥ 300 แถว ไม่แบ่งหน้า) ใหม่อยู่บน · แสดงชื่อไฟล์ · category · gender · colour · `conf_pct` · คำบรรยาย · ขนาดภาพ · สถานะ · `result-row` พร้อมแอตทริบิวต์ `data-*` 9 ตัวตาม [DESIGN ส่วน 7 ส่วนที่ 4](DESIGN.md#ส่วนที่-4--หน้าเว็บ--data-testid--แอตทริบิวต์) |
| **FR-07** | แก้ผล | ปุ่ม `override-open` เฉพาะผู้ตรวจทาน · กล่องโต้ตอบ `override-status` · `override-reason` · `override-submit` · `override-error` · `POST /api/items/{id}/override` ตรวจ G8 · เก็บประวัติในตาราง `overrides` แบบเพิ่มอย่างเดียว · `original_status` ไม่เปลี่ยน |
| **FR-08** | รายงานรายวัน `/report` | `report-date` (ค่าเริ่มต้นวันนี้ Asia/Bangkok) · `report-row` 1 แถวต่อร้าน (`U1`, `U2`) ตาม G9 · G10 · `report-export-csv` ดาวน์โหลด `GET /api/report.csv?date=` ตาม G11 |
| **FR-09** | สถานะระบบ `/telemetry` | `telemetry-pending` = จำนวนรายการปกติ `QUEUED` + `PROCESSING` · `upstream-row` 1 แถวต่อ upstream ตาม DESIGN ส่วน 6.5 |
| **FR-10** | สิทธิ์ (RBAC) | ตรวจทั้งระดับหน้า (กลับ `/login` หรือ 403) และระดับ API (401/403) ตาม G12 |
| **FR-11** | `build-stamp` และ health | ท้ายทุกหน้าแสดง `STUDENT_TAG` · `AI_MODE` · commit แบบสั้น · เวลา UTC ของเซิร์ฟเวอร์ · instance id ของ Vast.ai (โหมด GPU) · `GET /api/health` ตอบ 200 `{"status":"ok"}` เมื่อเว็บและฐานข้อมูลพร้อม |
| **FR-12** | โหมดจำลองและ API ทดสอบ | `AI_MODE=mock`: container `nginx` + `mock-ai-0` + `mock-ai-1` ใช้ API contract เดียวกับ vLLM · ผลมาจากชื่อไฟล์ `k<หมวด>_f<conf_pct>_d<L>` (ค่าตั้งต้น `kA_f90_d100`) · `gender = Unisex` · `colour = Black` · `poison` → 500 ทุกครั้ง · `fail2` → 500 ใน 2 ครั้งแรก · หน่วง `MOCK_DELAY_MS` · `POST /api/test/reset` และ `POST /api/test/dispatcher` เมื่อ `ENABLE_TEST_API=1` และมี `X-Test-Key` |
| **FR-13** | `BUG_MODE=1` | ทำให้กติกาผิดที่ค่าขอบ 3 ข้อตาม `BUGS-SECRET.md` จากไฟล์ `web/lib/rules.ts` ไฟล์เดียว ไม่มีคำใบ้บนหน้าเว็บ |
| **FR-14** | เตรียมข้อมูลและเทรน (`ai/train/`) | ดาวน์โหลด `ashraq/fashion-product-images-small` split `train` · ชุดเทรน = แถว 1,000–8,999 (8,000) · validation = แถว 9,000–9,999 (1,000) · **ไม่แตะแถวอื่น** · `split.json` (sha256 ของไฟล์ภาพ) · `labels.json` (ค่าที่พบในชุดเทรน) · `prompt.md` · `DATA-CARD.md` · เทรน LoRA บน `Qwen/Qwen3-VL-2B-Instruct` ด้วย `SEED` ในช่วง `train` ≤ 60 นาที · `train-log.csv` ทุก optimizer step · `val-log.csv` ทุก epoch (`val_metric` = `acc_mean`) · เลือก checkpoint จาก validation เท่านั้น · บรรจุ adapter เป็น `adapter.tar.gz` |
| **FR-15** | Serving และการวัด (`ai/serve/` · `ai/eval/` · `ai/loadgen/`) | vLLM `--enable-lora --lora-modules trained=<adapter>` พอร์ต `8001` (`CUDA_VISIBLE_DEVICES=0`) และ `8002` (`CUDA_VISIBLE_DEVICES=1`) หลัง NGINX พอร์ต 8080 · Baseline = model ชื่อ base (ไม่ใส่ adapter) บน vLLM ตัวเดียวกัน · สคริปต์วัดคุณภาพ (`baseline_predictions.jsonl` · `predictions.jsonl` · `val_predictions.jsonl`) ตาม ORDER ส่งพร้อมกัน 4 คำขอ · `loadgen` แบบ stream c1 · c2 · c3 (`loadgen_raw.jsonl` · `summary.json`) · Failover (`failover_timeline.json`) |
| **FR-16** | Live Training Dashboard (`app/dashboard/`) | หน้า 1280 × 720 มี 4 ช่อง (Vast.ai Instances · `nvidia-smi` · กราฟ loss/`acc_mean` · ความคืบหน้า eval) + นาฬิกา UTC · nonce · commit · phase · สคริปต์ Playwright จับภาพทุก 20 วินาที เบลออีเมล ยอดเงิน และ API key |

---

## 2. Business Rules (BR) — G1–G12 และ R1–R4 (16 ข้อ)

นิยาม: `conf_pct` = ⌊exp(ผลรวม logprob ของ token ในค่าของ `category`) × 100⌋ (0–100) · `L` = `desc_len` · `S` = ด้านสั้นของภาพที่อัปโหลด (พิกเซล อ่านจากไฟล์จริง) · ค่าร้อยละเทียบด้วยจำนวนเต็ม · ความยาวข้อความนับเป็น Unicode code point หลังตัดช่องว่างหัวท้าย

### 2.1 กติกากลาง G1–G12

| รหัส | เรื่อง | กติกา | ค่าขอบ 3 จุด (ต่ำกว่าเส้น · เท่ากับเส้น · สูงกว่าเส้น) |
|---|---|---|---|
| **G1** | ขนาดชุด | ชุดละ 1–30 รูป นอกช่วงนี้ปฏิเสธทั้งชุด | • เส้นบน 30: 29 → รับ · 30 → รับ · 31 → ปฏิเสธ<br>• เส้นล่าง 1: 0 → ปฏิเสธ · 1 → รับ · 2 → รับ |
| **G2** | ชนิดและขนาดภาพ | JPG หรือ PNG (ตรวจ magic bytes) ขนาด ≤ 5 × 1024 × 1024 = 5,242,880 ไบต์ มีรูปใดผิด ปฏิเสธทั้งชุด | • เส้นขนาด: 5,242,879 → รับ · 5,242,880 → รับ · 5,242,881 → ปฏิเสธ<br>• ชนิด: JPG → รับ · PNG → รับ · GIF/TXT → ปฏิเสธ |
| **G3** | งานด่วน | ติ๊กด่วนได้ทั้งชุด ชุดด่วนมีได้ไม่เกิน 5 รูป | • เส้น 5: 4 → รับ · 5 → รับ · 6 → ปฏิเสธทั้งชุด |
| **G4** | ลำดับ 4 : 1 | หยิบด่วนก่อนปกติ · เมื่อมีปกติรอ หยิบด่วนติดกันได้ไม่เกิน 4 รายการ รายการถัดไปต้องเป็นปกติ · กลุ่มเดียวกันเรียงตามเวลาที่รับ · วัดจาก `data-seq` | • ด่วนติดกัน 3 (มีปกติรอ) → ถัดไปเป็นด่วนได้ · ติดกัน 4 → ถัดไปต้องเป็นปกติ · ติดกัน 5 → ผิดกติกา<br>• ไม่มีปกติรอ → ด่วนติดกันกี่รายการก็ได้ |
| **G5** | ลองซ้ำ 3 ครั้ง | ไม่สำเร็จ = HTTP ≠ 200 · เกิน 60 วินาที · เชื่อมต่อไม่ได้ · คำตอบแปลงเป็น JSON ตาม schema ไม่ได้ · ส่งรวมไม่เกิน 3 ครั้ง · ไม่สำเร็จครบ 3 ครั้ง → `ERROR` · ส่งรายการนั้นใหม่ได้ | • ล้มเหลว 1 ครั้งแล้วสำเร็จ → ผลปกติ `attempts=2` · ล้มเหลว 2 ครั้งแล้วสำเร็จ → `attempts=3` · ล้มเหลว 3 ครั้ง → `ERROR` `attempts=3`<br>• เวลาตอบ 59 / 60 / 61 วินาที → สำเร็จ / สำเร็จ / ไม่สำเร็จ |
| **G6** | เพดาน 429 | P = รายการปกติ `QUEUED` + `PROCESSING` ทั้งระบบ · รับชุดปกติขนาด n เมื่อ P + n ≤ 200 · เกิน → 429 + `Retry-After` = max(60, ⌈(P + n − 200) ÷ 8⌉ × 60) · ชุดด่วนไม่นับและไม่ถูกปฏิเสธ | • P + n = 199 → รับ · 200 → รับ · 201 → 429 `Retry-After: 60`<br>• เกิน 8 / 9 / 17 (P + n = 208 / 209 / 217) → 60 / 120 / 180 วินาที |
| **G7** | ลำดับสถานะ | เข้าหลายเงื่อนไขใช้สถานะที่สำคัญที่สุด `INVALID` > `ALERT` > `WARN` > `OK` | • `kP_f40_d100` (R1 `ALERT` + R3 `WARN`) → `ALERT` · `kA_f40_d100` ที่ 49 × 80 (R4 + R1) → `INVALID` · `kP_f90_d19` (R2 + R3) → `WARN` |
| **G8** | การแก้ผล | ผู้ตรวจทานเท่านั้น · เหตุผล ≥ 10 ตัวอักษร · เก็บสถานะเดิม ผู้แก้ เวลา | • 9 ตัวอักษร → ปฏิเสธ · 10 → รับ · 11 → รับ |
| **G9** | อัตราปกติรายวัน | `ok_rate = OK ÷ (OK + WARN + ALERT) × 100` ปัดครึ่งขึ้นทศนิยม 1 ตำแหน่ง · ใช้สถานะหลังแก้ · ไม่นับ `INVALID` · `ERROR` · ตัวหาร 0 → `NA` · วันของรายการ = วันที่ส่งตาม Asia/Bangkok · คิดแบบจำนวนเต็ม `rate10 = ⌊(2000 × OK + D) ÷ (2 × D)⌋` เมื่อ D = OK + WARN + ALERT | • D = 0 → `NA` · 2/3 → `66.7` · 7/10 → `70.0`<br>• ปัดครึ่งขึ้น: 1/16 = 6.25 → `6.3` |
| **G10** | สีแดง | อัตราปกติที่ปัดแล้ว **ต่ำกว่า 75.0** → `data-alert="red"` (`rate10 < 750`) · `NA` ไม่แดง | • 74.9 (OK 125 / D 167) → `red` · 75.0 (OK 3 / D 4) → `none` · 75.1 (OK 127 / D 169) → `none` |
| **G11** | CSV | คอลัมน์ตามลำดับ `date,unit,total,ok,warn,alert,invalid,error,ok_rate` · `total` = รายการที่ได้สถานะสุดท้าย | • 9 คอลัมน์ตรงลำดับ · ตัวเลขตรงกับ `report-row` · `ok_rate` เป็น `NA` เมื่อตัวหาร 0 |
| **G12** | สิทธิ์ | ผู้ส่งงาน: ส่งและดูผลร้านตัวเอง · ผู้ตรวจทาน: ดูทุกร้าน แก้ผล ดูรายงาน · ผู้ดูแลระบบ: `/telemetry` อย่างเดียว | • `staff2` ไม่เห็นแถว `U1` · `admin1` ส่งงาน/แก้ผลไม่ได้ · `staff1` เปิด `/telemetry` ไม่ได้ |

### 2.2 กติกาเฉพาะ ShopSnap R1–R4

| รหัส | เรื่อง | เงื่อนไข → สถานะ | ค่าขอบ 3 จุด (ภาพ 60 × 80 ยกเว้น R4) |
|---|---|---|---|
| **R1** | ความมั่นใจของหมวดหมู่ | `conf_pct` ≥ 80 → `OK` · 50 ≤ `conf_pct` ≤ 79 → `WARN` · `conf_pct` < 50 → `ALERT` | • เส้น 80: `kA_f79_d100` → `WARN` · `kA_f80_d100` → `OK` · `kA_f81_d100` → `OK`<br>• เส้น 50: `kA_f49_d100` → `ALERT` · `kA_f50_d100` → `WARN` · `kA_f51_d100` → `WARN` |
| **R2** | ความยาวคำบรรยาย | L < 20 หรือ L > 200 → อย่างน้อย `WARN` | • เส้น 20: `kA_f90_d19` → `WARN` · `kA_f90_d20` → `OK` · `kA_f90_d21` → `OK`<br>• เส้น 200: `kA_f90_d199` → `OK` · `kA_f90_d200` → `OK` · `kA_f90_d201` → `WARN` |
| **R3** | หมวดที่ต้องตรวจฉลาก | `category` = `Personal Care` (เทียบไม่สนตัวพิมพ์ หลัง trim) → อย่างน้อย `WARN` | • ไม่มีค่าขอบตัวเลข: `kP_f90_d100` → `WARN` · `kA_f90_d100` · `kC_f90_d100` · `kF_f90_d100` → `OK` |
| **R4** | ภาพเล็กเกิน | S < 50 → `INVALID` | • เส้น 50 (`kA_f90_d100`): ภาพ 49 × 80 → `INVALID` · 50 × 80 → `OK` · 51 × 80 → `OK` |

---

## 3. Non-Functional Requirements (8 ข้อ)

| รหัส | หมวด | ข้อกำหนด (ตัวเลข) |
|---|---|---|
| **NFR-01** | Serving SLO | ทุกขั้นโหลด (N = 1, 2, 4, …, 512 · warm-up 10 วินาที + วัด 60 วินาที ผ่าน `http://127.0.0.1:8080` · `stream: true` · `max_tokens 160` · timeout 60 วินาทีถึง chunk สุดท้าย) ถือว่าผ่านเมื่อ **p95 ของ `ttft_ms` ≤ 2,000 ms** **และ p5 ของ `speed_tps` ≥ 15.0 token/วินาที** (nearest-rank จากคำขอที่สำเร็จ) **และ error rate < 1%** |
| **NFR-02** | คุณภาพโมเดล | บนชุดวัดผลลับ 200 รูป `acc_mean` ของโมเดลที่เทรน **≥ 62.0** และ **สูงกว่า Baseline ≥ 3.0 จุด** · ใช้ prompt · `labels.json` · `image_size` · `temperature 0` · `max_tokens 160` ชุดเดียวกันทั้ง 2 รุ่น |
| **NFR-03** | Failover | ระบบแบบที่ 3 หยุด vLLM ของกลุ่ม GPU 1 (พอร์ต 8002) ที่วินาทีที่ 30 ของการทดสอบ 90 วินาที (N_f = max(1, ⌊ความจุ c3 × 0.5⌋)) → **error ในช่วง [40, 90) = 0** · บันทึก `stream_broken` แยกช่วง · โหมดจำลอง `docker compose stop mock-ai-1` รอ 10 วินาที ส่ง 20 รูป → ไม่มี `ERROR` ครบ 20 |
| **NFR-04** | เวลาเปิดระบบ | 3 คำสั่ง (`cd hw/app` · `cp .env.example .env` · `docker compose up -d --build`) แล้ว `/api/health` ตอบ 200 ภายใน **600 วินาที** · ชุด 30 รูปในโหมดจำลองได้สถานะสุดท้ายครบภายใน **60 วินาที** |
| **NFR-05** | ความปลอดภัย | ทุกคำขอ Dispatcher → NGINX มี `Authorization: Bearer <AI_API_KEY>` (ไม่มี → 401) · ไม่มี key · token · `.env` · storage state ใน repository ทุก branch · ภาพและวิดีโอเบลออีเมล ยอดเงิน API key · session `HttpOnly` + `SameSite=Lax` · API ทดสอบเปิดเมื่อ `ENABLE_TEST_API=1` และต้องมี `X-Test-Key` · ภาพของชุดวัดผลลับไม่ออกนอกเครื่องที่เช่า |
| **NFR-06** | ความถูกต้องและร่องรอย | Outbox ใช้ `FOR UPDATE SKIP LOCKED` และ lock แถว `dispatch_state` กัน race ของ G4 · G6 · `overrides` เพิ่มอย่างเดียว · `request_id` และ `x_upstream` อ่านจาก header ของ NGINX ไม่สร้างเอง · ล็อก NGINX ใช้ `log_format hw` ป้าย `hw-11b-26wzgy` · `answer` คำนวณซ้ำจาก `raw` ได้ตรง (K9) |
| **NFR-07** | ทำซ้ำได้และไม่รั่ว | ใช้ `SEED = 3029170927` กับทุกไลบรารี · ใช้เฉพาะแถว 1,000–9,999 ของ Dataset · ไม่ใช้แถว 0–999 · ≥ 10,000 หรือชุดวัดผลลับในการเทรน เลือก checkpoint หรือปรับ prompt (K6) · ช่วง `train` **≤ 60 นาที** |
| **NFR-08** | ทดสอบได้ | ทุกหน้ามี `data-testid` และ `data-*` ครบตาม DESIGN ส่วน 7 · กติกาอยู่ไฟล์เดียว `web/lib/rules.ts` · `/results` แสดง ≥ 300 แถวในหน้าเดียว |

---

## 4. Traceability: User Story → Requirement

ทุกเรื่อง Must มี Requirement ≥ 1 ข้อ

| User Story | ระดับ | FR | BR | NFR |
|---|---|---|---|---|
| US-01 เข้าสู่ระบบ | Must | FR-01, FR-10 | G12 | NFR-05, NFR-08 |
| US-02 ส่งเป็นชุด 1–30 | Must | FR-02, FR-03 | G1 | NFR-04, NFR-06 |
| US-03 ตรวจชนิดและขนาดไฟล์ | Must | FR-02 | G2 | NFR-06 |
| US-04 ชุดด่วน | Must | FR-02, FR-03 | G3 | NFR-06 |
| US-05 ลำดับ 4 : 1 | Must | FR-04 | G4 | NFR-06 |
| US-06 คิวล้น 429 | Must | FR-02, FR-09 | G6 | NFR-06 |
| US-07 ลองซ้ำ 3 ครั้ง | Must | FR-04, FR-12 | G5 | NFR-03 |
| US-08 หมวด เพศ สี คำบรรยาย | Must | FR-04, FR-05, FR-14 | G5 | NFR-02 |
| US-09 ความมั่นใจของหมวดหมู่ | Must | FR-05 | R1, G7 | NFR-06 |
| US-10 ความยาวคำบรรยาย | Must | FR-05 | R2 | NFR-08 |
| US-11 Personal Care | Must | FR-05 | R3, G7 | NFR-08 |
| US-12 รูปเล็กเกิน + ลำดับสถานะ | Must | FR-02, FR-05 | R4, G7 | NFR-08 |
| US-13 ดูผลร้านตัวเอง | Must | FR-06, FR-10 | G12 | NFR-08 |
| US-14 แก้ผล | Must | FR-07, FR-10 | G8, G12 | NFR-06 |
| US-15 รายงานรายวัน | Must | FR-08 | G9, G10, G12 | NFR-08 |
| US-16 CSV | Must | FR-08 | G11 | NFR-08 |
| US-17 หน้าสถานะระบบ | Must | FR-09, FR-10 | G12 | NFR-03 |
| US-18 ความแม่นยำ | Must | FR-14, FR-15 | R1–R4 | NFR-02, NFR-07 |
| US-19 ตอบไว ไหลต่อเนื่อง | Should | FR-04, FR-15 | G5 | NFR-01, NFR-04 |
| US-20 Failover + API key | Should | FR-04, FR-12, FR-15 | — | NFR-03, NFR-05 |
| US-21 แสดงป้ายและคำบรรยาย | Could | FR-05, FR-06 | — | — |
