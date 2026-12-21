# พรอมต์ที่ใช้จริงทุกขั้น

บันทึกพรอมต์ตามลำดับเวลา · คำตอบของ AI แต่ละขั้นเก็บใน [`results/answers/`](results/answers/)

| ขั้น | วันที่ (เวลาไทย) | เครื่องมือ / บัญชี | ไฟล์คำตอบ |
|---|---|---|---|
| A1–A4 | 2026-12-15 | Claude Code (Opus 5.5) | [results/answers/A-phase.md](results/answers/A-phase.md) |
| B1–B2 | 2026-12-16 | Claude Code (Opus 5.5) · dag-planner ใน container multi-account | [plan/PLAN.md](plan/PLAN.md) |
| B3 | 2026-12-16 | agent-team: yolo1 · yolo2 (Claude) · cyolo1 (Codex) | [plan/REPORT.md](plan/REPORT.md) · [app/TEST-RESULT.md](app/TEST-RESULT.md) |
| D1–D3 | 2026-12-16 | Claude Code (Opus 5.5) · playwright-cli · ตรวจไขว้: cyolo1 (Codex) | [test/EXPLORATION.md](test/EXPLORATION.md) · [test/TEST-PLAN.md](test/TEST-PLAN.md) · [test/PLAN-REVIEW.md](test/PLAN-REVIEW.md) |
| D4–D5 | 2026-12-16 | Claude Code (Opus 5.5) · Playwright ใน container multi-account | [test/TEST-REPORT.md](test/TEST-REPORT.md) · [test/BUG-HUNT.md](test/BUG-HUNT.md) |

---

## A1–A4 · Requirement และ Design

```text
อ่านโจทย์ ShopSnap
สร้างโฟร์เดอร์ track-b พร้อมโคร้งสร้างเลย และตรวจสอบงานที่สามารถทำได้ก่อน ที่ไม่ต้องรอการเช่าเครื่อง
เริ่มระยะ A ของ ShopSnap
```

บริบทที่ AI ใช้ประกอบ:
- README.md ของโจทย์กลาง (05_Final_Homework)
- ไฟล์โจทย์ `04_shopsnap.md` (คัดลอกเป็น `docs/PROBLEM.md`)
- รูปแบบเอกสารระยะ A ของ repository แทร็ก A (`cwn-id11-track-a`)

---

## B1–B2 · แตกบล็อกและวางแผน

```text
เริ่มระยะ B
```

สิ่งที่ AI ทำ: เขียน `plan/blocks.json` 14 บล็อก (cyolo · yolo · review · image) โดยใช้รูปแบบบล็อกของแทร็ก A แล้วปรับให้เป็นของ ShopSnap → `dagplan.py dag shopsnap` → `plan shopsnap` (โควตาจริง) → what-if `plan shopsnap --accounts yolo1:5,yolo2,cyolo1` (เก็บเป็น `PLAN-whatif.md` · `gantt-whatif.png`) → `plan shopsnap` อีกครั้งเพื่อคืนแผนหลัก แล้วเขียนส่วน 7–9 ของ `PLAN.md` (บล็อกเสี่ยง · what-if · การปรับแผน)

บริบทที่ส่งเข้า container: `docs/` (ยกเว้น `BUGS-SECRET.md`) และ README ของโจทย์กลางเป็น `spec/README-central.md`

---

## B3 · ให้ทีมรันจริง

```text
รันเลย
โอเคร แต่ถ้าบัญชี claude ใช้ไป 70 %  แล้วให้หยุดก่อน
```

สิ่งที่ AI ทำ: `dagplan.py export shopsnap` → `run shopsnap --detach` (run `shopsnap-20261216-103808`) → B07 B12 หมดเวลา 600 วินาที → สร้าง `graph-resume.json` (timeout 1,800 วินาทีสำหรับ B07 B12 B14 + หมายเหตุใน prompt) → `team.py run graph-resume.json --resume` → โควตา 5 ชั่วโมงของ Claude หมด 11:07 → resume อีกครั้ง 15:45 หลังรีเซ็ต พร้อมตัวเฝ้าโควตาที่หยุดทีมเมื่อถึง 70% ตามที่ผู้ใช้สั่ง (ไม่ถึง) → `dagplan.py report shopsnap` → คัดลอก `app/` (ไม่รวม node_modules · .env · fixtures ที่สร้างใหม่ได้) และ `agent-team/` เข้า repo → เปิดระบบด้วย 3 คำสั่งบนเครื่องเรา (`/api/health` 200 ใน 75 วินาที) และลองส่งชุด 4 รูปด้วย curl

## D1–D5 · ทดสอบ

คำสั่งของผู้สอบ: "เริ่มระยะ D เลย แต่ถ้าใช้ถึง 70% แล้วให้หยุดก่อน" (ตั้งตัวเฝ้าโควตา Claude ทุก 90 วินาที ถ้า session หรือ week ≥ 70% ให้หยุด)

| ขั้น | สิ่งที่สั่ง Claude Code | ผล |
|---|---|---|
| D1 | เขียน 4 charter พร้อมผลที่คาดก่อนเปิดเว็บ แล้วสำรวจด้วย playwright-cli บนระบบที่ host (พอร์ต 3430) | 16/16 ตรงคาด · 3 ข้อสังเกตกลายเป็น TC-EXP-1/2 · ภาพใน `test/evidence/exploration/` |
| D2 | สร้าง TEST-PLAN จาก TEST-DATA ส่วน 2–5 + charter (สคริปต์สร้างตาราง เพื่อให้รหัสตรงกับ spec) | 91 TC · ★ 22 · Traceability FR-01..16 · G1–G12 · R1–R4 · Exit Criteria 6 ข้อ |
| D3 | `team.py run graph.json --workers cyolo1 --run-id shopsnap-d3-20261216` ให้ Codex ตรวจตามเกณฑ์ 4 ข้อ โดยไม่ส่ง BUGS-SECRET | 5 ข้อค้นพบ (สูง 1) แก้ครบ → `test/PLAN-REVIEW.md` |
| D4 | เพิ่มเทสต์ที่ขาดใน spec + อัดวิดีโอทุกเทสต์ (`E2E_VIDEO_DIR`) แล้วรันใน container ด้วย `BUG_MODE=0` · แปลงเป็น GIF ด้วย `test/tools/make_gifs.py` | `test/TEST-REPORT.md` · `evidence/gif/` |
| D5 | รันชุดเดียวกันด้วย `BUG_MODE=1` ก่อนเปิด BUGS-SECRET แล้วเทียบผล | `test/BUG-HUNT.md` |
| เตรียม M·C·E | "เริ่มทำ RUNBOOK-GPU และ DELIVERY ของแทร็ก B เลย" · เทียบกับ RUNBOOK/DELIVERY ของแทร็ก A · ซ้อม `capture.mjs --dry-run` (เฟรม timelapse) · ตรวจลำดับ ORDER เทียบ `run_eval.order_ids` | `docs/RUNBOOK-GPU.md` · `DELIVERY.md` · แม่แบบ `results/{train/COMPARE,serving/SERVING,deploy/E2E,cost}.md` · `capture.mjs --phase` · `cluster.sh --max-model-len` |
| R-1 · R-2 | "แก้ไข R-1 ให้ตรงกับโจทย์ และทำ R-2 เตรียมไว้เลย" · อ่าน README ข้อ `upstream-row` (30 วินาทีเป็นข้อกำหนด) และ Failover (หยุดทุก process ที่วินาทีที่ 30 ±2) · ซ้อม `gpu-scenes.mjs` กับระบบจำลองใน container (mock-ai-1 แทน GPU 1) | `cluster.sh kill-gpu` + หยุดทั้ง process group · `ai/tests/test_cluster.py` · `e2e/gpu-scenes.mjs` · `dashboard/backcheck.mjs` · `make_gifs.py --one` |
| R-7 | "แก้ไขแทร็ก A ในส่วนที่ขาดและข้อเสี่ยงที่สามารถแก้ไขได้" (2026-12-17) · ระหว่างซ้อมแทร็ก A พบว่า `nginx -s reload -c` ไม่เปลี่ยนไฟล์ conf → แก้ `ai/serve/cluster.sh` ให้ปิด master เดิมแล้วเปิดใหม่ · ซ้อมกับ NGINX จริงผ่าน · pytest ai/ 211 ผ่าน | `docs/RUNBOOK-GPU.md` R-7 |

หยุดที่โควตา Claude 70% เมื่อ 2026-12-16 16:41 ตามคำสั่ง แล้วทำต่อ 2026-12-17 เมื่อผู้สอบสั่ง "ทำต่อได้เลย" (โควตา session 3%) · ผล D4 รอบสุดท้าย 91/91 TC · D5 จับได้ 3/3

## วันเช่าเครื่อง · ระยะ M · C · E (2026-12-21)

| ขั้น | คำสั่งของผู้สอบ | สิ่งที่ AI ทำ · ผล |
|---|---|---|
| เตรียม | "ตรวจสอบความพร้อมของเครื่องสำหรับการทำข้อ B" | ตรวจ login Vast ของ capture (เบลอครบ) · ค้นเครื่อง 2 GPU ≥ 24 GB ที่ CUDA ≥ 12.8 (vLLM) และไม่อยู่ในจีน (Hugging Face) · เครื่องแรก (A10 × 2) ถูกเช่าไปก่อน จึงเสนอ 2 ตัวเลือก |
| เช่า | "63241931 (3090 ญี่ปุ่น)" | `vastai create instance` → `67116166` · image `pytorch/pytorch:2.8.0-cuda12.8-cudnn9-runtime` · disk 60 GB · ป้าย `hw-11b-26wzgy` · ส่งโค้ด · `recorder.py` (sha ตรง) · ชุดลับ · ผู้สอบสร้าง `AI_API_KEY` และใส่ token เองแล้วรัน `start_b.sh` |
| setup (M1) | "ทำต่อ" | แก้ 3 จุดระหว่างทาง: `brotli` 1.1 ทำให้ดาวน์โหลดจาก HF ล้ม → อัปเกรด ≥ 1.2 · Triton ต้องใช้ gcc → `build-essential` · batch 8 OOM บน 24 GB → micro-batch 4 × `grad_accum` 4 · แก้ `capture.mjs` ไม่ใช้ ssh ControlMaster บน Windows · ซ้อม `--steps 1` และ `--check-adapter` ผ่าน |
| train (M2) | "ประเมินอีกทีตอน train เสร็จ ว่าเครดิตจะยังทำจบถึง failover + teardown" · "บอกฉันเป็นระยะด้วยนะ" (ทุก 15 นาที) | 1,000 step · 44.9 นาที · val_metric 87.7 · tunnel หลุดกลางทางทำให้ timelapse ภาพที่ 14–44 ค้าง → เปลี่ยนเป็น tunnel ต่อใหม่อัตโนมัติ · ผู้สอบเลือก "ใช้ผลรอบนี้" แทนเทรนใหม่ (เกินเพดาน 60 นาที + adapter เปลี่ยน) |
| eval (M3) | "ทำต่อเลย" (หลังประเมินเครดิต $1.15 พอ) | val 74.5 → 87.7 · ชุดลับ 200 / 200 ทั้ง 2 โมเดล · error 0 |
| serve (C1) | ผู้สอบรัน `set-key-b.ps1` ใส่คีย์ลง `.env` เอง (ตรวจ sha ตรงกับเครื่องเช่า) | build เว็บ (DNS กระตุก 2 รอบ) · `gpu-scenes.mjs e2e` 10 / 10 ทั้ง 2 GPU |
| load · failover (C3 · C4) | "โอเครทำต่อ" | c1 4 · c2 128 · c3 128 · GIF load (ต้องสร้าง fixture ด้วย `make_fixtures.py` ก่อน) · failover รอบแรกไม่ผ่าน: error ใน [40, 90) = 121,239 จาก `max_fails=1` → แก้ conf ใน repo · ไม่รันซ้ำเพราะ README ใช้รอบแรก |
| teardown · E | "ลบเครื่องเลย" · "ดูแล้วไม่หลุด" | timelapse mp4 · recorder `final_push=ok` · คืนไฟล์ adapter ที่ถูก gzip โดยไม่ตั้งใจ (sha ตรง heartbeat) · ผลทุกไฟล์ตรง heartbeat · ลบเครื่อง 14:29Z · `vast_backcheck.mp4` (50.5 วินาที) ผู้สอบดูก่อน push |
| รายงาน | "ทำต่อ" | E2E · SERVING · COMPARE (ดูภาพชุดลับเองนอก repo · ลง 3 `id` ที่มั่นใจ) · DELIVERY · PROMPTS |
