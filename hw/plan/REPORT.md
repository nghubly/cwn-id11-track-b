# REPORT · shopsnap

**run:** `shopsnap-20261216-103808` · `/workspace/.agent-team/shopsnap-20261216-103808` · โจทย์: ShopSnap (ข้อ 4 แทร็ก B): เว็บ Next.js + PostgreSQL + Outbox/Dispatcher + NGINX least_conn + mock-ai 2 ตัว (OpenAI-compatible) ที่เปิดด้วย 3 คำสั่ง (cd hw/app · cp .env.example .env · docker compose up -d --build) และผ่านกติกา G1–G12 · R1–R4 ตาม ../docs/ (REQUIREMENTS · DESIGN · TEST-DATA) พร้อมสคริปต์ AI (เทรน LoRA ของ Qwen3-VL-2B · serve ด้วย vLLM · eval · loadgen) และ Live Training Dashboard สำหรับระยะ M/C

## ตารางบล็อก (แผน vs จริง)

| บล็อก | สกิล | บัญชีแผน | บัญชีจริง | นาทีแผน | นาทีจริง | tokens (ไม่รวม cache read) | ครั้ง | สถานะ | ไฟล์ผล |
|---|---|---|---|---|---|---|---|---|---|
| **B01** | ⚙️ cyolo | cyolo1(ทำ) | cyolo1(ทำ) | 1.11 | 0.78 | 15,387 | 1 | ok | ✅ docker-compose.yml |
| B02 | 🔍 review | yolo2(ทำ), cyolo1(ตรวจ) | yolo1(ทำ), cyolo1(ตรวจ) | 3.51 | 6.07 | 162,821 | 2 | ok | ✅ web/lib/rules.ts |
| **B03** | 🧠 yolo | yolo1(ทำ) | yolo1(ทำ) | 2.95 | 1.67 | 55,639 | 1 | ok | ✅ web/db/migrations/001_init.sql |
| B04 | ⚙️ cyolo | cyolo1(ทำ) | cyolo1(ทำ) | 1.11 | 1.13 | 18,789 | 1 | ok | ✅ mock-ai/server.py |
| **B05** | ⚙️ cyolo | cyolo1(ทำ) | cyolo1(ทำ) | 1.11 | 0.97 | 16,178 | 1 | ok | ✅ web/lib/auth.ts |
| **B06** | 🧠 yolo | yolo2(ทำ) | yolo2(ทำ) | 5.89 | 1.93 | 74,667 | 1 | ok | ✅ web/app/api/batches/route.ts |
| B07 | 🔍 review | yolo1(ทำ), cyolo1(ตรวจ) | yolo1(ทำ), yolo2(ทำ), cyolo1(ตรวจ) | 7.02 | 3.60 | 777,036 | 8 | ok | ✅ web/lib/dispatcher.ts |
| B08 | ⚙️ cyolo | cyolo1(ทำ) | cyolo1(ทำ) | 1.11 | 1.25 | 25,306 | 1 | ok | ✅ web/app/results/page.tsx |
| B09 | 🧠 yolo | yolo1(ทำ) | yolo1(ทำ) | 2.95 | 0.37 | 33,966 | 1 | ok | ✅ web/app/report/page.tsx |
| B10 | 🖼️ image | cyolo1(ทำ) | cyolo1(ทำ) | 0.50 | 1.00 | 40,172 | 2 | ok | ✅ web/public/logo.png |
| B11 | 🧠 yolo | yolo1(ทำ) | yolo2(ทำ) | 5.89 | 8.33 | 169,204 | 1 | ok | ✅ e2e/shopsnap.spec.ts |
| B12 | 🧠 yolo | yolo2(ทำ) | yolo1(ทำ), yolo2(ทำ) | 5.89 | 6.63 | 468,422 | 3 | ok | ✅ ai/train/train.py |
| B13 | ⚙️ cyolo | cyolo1(ทำ) | cyolo1(ทำ) | 2.23 | 1.50 | 45,181 | 1 | ok | ✅ ai/serve/cluster.sh |
| **B14** | 🧠 yolo | yolo2(ทำ) | yolo2(ทำ) | 2.95 | 19.70 | 10,527 | 1 | ok | ✅ TEST-RESULT.md |

- tokens รวมของบล็อก **1,913,295** = ผลรวมจาก ledger ของ run (25 การเรียก) **1,913,295** ✅ ตรงกัน
- การเรียกที่ไม่ใช่บล็อก (ตรวจความพร้อม ฯลฯ): 0 ครั้ง · 0 tokens (ไม่นับในตาราง)
- เวลารวม: แผน 15.1 นาที · จริง 333.7 นาที
- บล็อกเสร็จ 14/14

## ภาพ

![Gantt จริง](gantt-actual.png)

![แผน vs จริง](compare.png)

## ความต่างระหว่างแผนกับของจริง

- B02: แผน yolo2(ทำ), cyolo1(ตรวจ) → จริง yolo1(ทำ), cyolo1(ตรวจ)
- B07: แผน yolo1(ทำ), cyolo1(ตรวจ) → จริง yolo1(ทำ), yolo2(ทำ), cyolo1(ตรวจ)
- B11: แผน yolo1(ทำ) → จริง yolo2(ทำ)
- B12: แผน yolo2(ทำ) → จริง yolo1(ทำ), yolo2(ทำ)
- (export ส่งเป็นฝั่ง yolo/cyolo ไม่ผูกบัญชี เพื่อให้ failover ของ agent-team ทำงาน → agent-team เลือกบัญชีในฝั่งเองตามโหลด/โควตา ดู references/run.md)
- event worker_stop:  → โควตา 91% ≥ เกณฑ์ 80%
- event worker_stop:  → โควตา 103% ≥ เกณฑ์ 80%

## ตัวปรับเวลา k (calib.json)

`/workspace/plans/calib.json`: {"cyolo": 0.0501, "review": 0.1778, "yolo": 0.3434, "image": 0.1333}

k = นาทีจริง ÷ นาทีแผน (ก่อนคูณ k) แยกตามสกิล · `plan` ครั้งถัดไปคูณเวลาแต่ละบล็อกด้วย k ของสกิลนั้น

## หมายเหตุ (เขียนเพิ่มหลัง run)

- **เวลารวมจริง 333.7 นาทีไม่ใช่เวลาทำงาน:** ทีมทำงานจริง 3 ช่วงตาม `ledger.jsonl` คือ 10:38–10:49 (run แรก) · 10:55–11:07 (resume ครั้งที่ 1) · 15:45–16:12 (resume ครั้งที่ 2 หลังโควตา 5 ชั่วโมงของ Claude รีเซ็ต 15:30) รวมราว **50 นาที** เทียบแผน 15.1 นาที ช่วงที่เหลือคือการรอโควตา
- **บล็อกที่คลาดจากแผนมากที่สุด: B14 (แผน 2.95 → จริง 19.70 นาที · 6.7 เท่า):** `export` สั่งให้แต่ละบล็อกเขียนเฉพาะไฟล์ผลของตัวเอง B01–B13 จึงทิ้งช่องว่างไว้ให้บล็อกรวม (`web/package.json` · Dockerfile · `.env.example` · `nginx/*.conf` · หน้า `/login` `/submit` `/telemetry` · API `/api/report` `/api/report.csv` `/api/telemetry` `/api/items` · volume `/data/uploads`) ซึ่งบันทึกไว้ใน `board.md` · B14 เติมทั้งหมด build ด้วย docker แล้วรันชุดทดสอบครบ 2 รอบ (E2E 86 ข้อ ~4 นาทีต่อรอบ) · tokens ของ B14 ใน ledger ต่ำ (10,527) เพราะเวลาส่วนใหญ่อยู่ที่ build และรอผลทดสอบ ไม่ใช่การเขียน
- **B07 ใช้ token มากที่สุด (777,036 · 8 การเรียก):** run แรก yolo1 (opus/xhigh) หมดเวลา 600 วินาทีก่อนเขียนไฟล์ · resume ครั้งที่ 1 yolo2 เขียนได้ cyolo1 สั่งแก้ 2 รอบ (ไม่มี `lib/image.ts` จึงยังไม่ขยายภาพตาม DESIGN 5.1) รอบที่ 3 ล้มเพราะโควตาหมด · resume ครั้งที่ 2 yolo1 แก้ต่อและ cyolo1 APPROVED รอบแรก
- **B12 หมดเวลา 600 วินาทีใน run แรก:** ได้ `common.py` `prepare_data.py` `prompt.py` แล้วหยุด · ก่อน resume ปรับ `timeout` ของ B07 B12 B14 เป็น 1,800 วินาที และเพิ่มหมายเหตุใน prompt (ไฟล์ที่มีแล้ว · ห้ามติดตั้ง torch/vllm เพื่อทดสอบ · เขียนไฟล์ทีละไฟล์) ผ่าน `team.py run graph-resume.json --resume`
- **B10 ไม่ได้ภาพใน run แรก** (`bad_output`) แต่ได้ใน resume ครั้งที่ 1 · B14 ไม่รอ B10 ตามที่ปรับในแผน จึงไม่ถูกบล็อก
- **What-if ในแผนเกิดจริงแบบหนักกว่า:** ทั้ง yolo1 และ yolo2 ชนเพดาน 5 ชั่วโมงพร้อมกัน (โควตาร่วม เวลารีเซ็ตเท่ากัน) ตามที่เตือนไว้ใน PLAN ส่วน 8 · ฝั่ง cyolo ทำงานต่อได้ แต่งานที่เหลือเป็นฝั่ง yolo ทั้งหมด
- **ผลทดสอบของ B14** ([../app/TEST-RESULT.md](../app/TEST-RESULT.md)): vitest 220/220 (รวมเทสต์ PostgreSQL) · pytest mock-ai 41 · ai 209 · Playwright 86 ผ่าน 0 ล้ม · `/api/health` 200 ใน 73 วินาที · ใน container ใช้พอร์ต 3431 เพราะ 3430 ถูก stack ของแทร็ก A ใช้อยู่ (ค่าตั้งต้นใน compose ยังเป็น 3430)
- ค่า k ใหม่ (cyolo 0.05 · yolo 0.34) ยังบอกว่าแผนประเมินเวลาเขียนโค้ดเกินจริง แต่คอขวดจริงคือโควตาของ Claude และบล็อกรวมระบบ
