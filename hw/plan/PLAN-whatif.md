# PLAN · shopsnap

**โจทย์:** ShopSnap (ข้อ 4 แทร็ก B): เว็บ Next.js + PostgreSQL + Outbox/Dispatcher + NGINX least_conn + mock-ai 2 ตัว (OpenAI-compatible) ที่เปิดด้วย 3 คำสั่ง (cd hw/app · cp .env.example .env · docker compose up -d --build) และผ่านกติกา G1–G12 · R1–R4 ตาม ../docs/ (REQUIREMENTS · DESIGN · TEST-DATA) พร้อมสคริปต์ AI (เทรน LoRA ของ Qwen3-VL-2B · serve ด้วย vLLM · eval · loadgen) และ Live Training Dashboard สำหรับระยะ M/C

วางแผนเมื่อ 16/12/2026 10:36 · MAX_AGENTS 6 · บัญชี cyolo1, yolo1, yolo2 · ตัวปรับเวลา k {"cyolo": 0.0594, "review": 0.1937, "yolo": 0.2357, "image": 0.0667, "*": 0.1542}

> แผนนี้ยังไม่ได้รันจริง — KC-QUEST เลือกบัญชีจากโควตา แล้วจำลองเวลาตาม dependency

## 1) โควตาของแต่ละบัญชี

| บัญชี | แพลน | ใช้ไป 5 ชม. | ใช้ไปสัปดาห์ | headroom | รีเซ็ต/หมดอายุ (ชม.) | U | slot | ที่มา |
|---|---|---|---|---|---|---|---|---|
| cyolo1 | free | 0% | 0% | **100%** | 677.0 | 0.034 | 3 | team.py quota |
| yolo1 | default | 95% | 0% | **5%** | 168.0 | 0.125 | 1 | สมมติ (--accounts) |
| yolo2 | default | 5% | 31% | **69%** | 74.4 | 0.244 | 3 | team.py quota |


## 2) DAG + สกิล + บัญชี

![DAG](dag.png)

**สายวิกฤต:** B01 → B03 → B05 → B06 → B14 · ยาว 9M tok

## 3) ตารางแจกงาน (เหตุผล KC-QUEST ทุกบล็อก)

| บล็อก | สกิล | ชื่อ | ขนาด · c | รอ | rank | บัญชี (บทบาท) | เริ่ม–จบ (นาที) | เหตุผล KC-QUEST |
|---|---|---|---|---|---|---|---|---|
| **B01** | ⚙️ cyolo | โครงโปรเจกต์ + compose | M · 1.5 | – | 9 | cyolo1 (ทำ) | 0.0–1.1 | ทำ: cyolo1 26.4 (U=0.034 F=0.005 S=0.961 S=0.7 L=0.0) · 1.50M ≈ 5ชม. 3.9% / สัปดาห์ 0.49% |
| B10 | 🖼️ image | โลโก้ ShopSnap | S · 0.6 | – | 0.6 | cyolo1 (ทำ) | 0.0–0.5 | ทำ: cyolo1 12.9 (U=0.034 F=0.002 S=0.945 S=0.047 L=0.333) · 0.60M ≈ 5ชม. 1.56% / สัปดาห์ 0.2% |
| **B03** | 🧠 yolo | schema + migration + seed | M · 1.5 | B01 | 7.5 | yolo2 (ทำ) | 1.1–4.1 | ทำ: yolo2 36.1 (U=0.244 F=0.007 S=0.911 S=0.833 L=0.0) · 1.50M ≈ 5ชม. 3.9% / สัปดาห์ 0.49% |
| B02 | 🔍 review | rules.ts + answer.ts + unit test | M · 1.5 | B01 | 6 | yolo2 (ทำ), cyolo1 (ตรวจ) | 1.1–4.6 | ทำ: yolo2 29.7 (U=0.244 F=0.007 S=0.872 S=0.667 L=0.333) · 1.50M ≈ 5ชม. 3.9% / สัปดาห์ 0.49% <br> ตรวจ: cyolo1 22.4 (U=0.034 F=0.001 S=0.934 S=0.467 L=0.0) · 0.45M ≈ 5ชม. 1.17% / สัปดาห์ 0.15% |
| B04 | ⚙️ cyolo | mock-ai + NGINX จำลอง | M · 1.5 | B01 | 6 | cyolo1 (ทำ) | 1.1–2.2 | ทำ: cyolo1 18.6 (U=0.034 F=0.005 S=0.895 S=0.467 L=0.333) · 1.50M ≈ 5ชม. 3.9% / สัปดาห์ 0.49% |
| B11 | 🧠 yolo | fixtures + Playwright E2E | L · 3 | B01 | 4.5 | yolo2 (ทำ) | 1.1–7.0 | ทำ: yolo2 22.8 (U=0.244 F=0.014 S=0.794 S=0.5 L=0.667) · 3.00M ≈ 5ชม. 7.8% / สัปดาห์ 0.98% |
| **B05** | ⚙️ cyolo | auth + RBAC + layout | M · 1.5 | B03 | 6 | cyolo1 (ทำ) | 4.1–5.2 | ทำ: cyolo1 18.0 (U=0.034 F=0.005 S=0.856 S=0.467 L=0.333) · 1.50M ≈ 5ชม. 3.9% / สัปดาห์ 0.49% |
| B12 | 🧠 yolo | ai/train (LoRA) + Live Dashboard | L · 3 | B01 | 4.5 | yolo2 (ทำ) | 4.1–10.0 | ทำ: yolo2 21.6 (U=0.244 F=0.015 S=0.716 S=0.5 L=0.667) · 3.00M ≈ 5ชม. 7.8% / สัปดาห์ 0.98% |
| B07 | 🔍 review | Dispatcher + Test API (G4 G5) | L · 3 | B02, B03, B04 | 4.5 | yolo2 (ทำ), cyolo1 (ตรวจ) | 4.6–11.6 | ทำ: yolo2 20.5 (U=0.244 F=0.015 S=0.638 S=0.5 L=0.667) · 3.00M ≈ 5ชม. 7.8% / สัปดาห์ 0.98% <br> ตรวจ: cyolo1 15.8 (U=0.034 F=0.003 S=0.832 S=0.35 L=0.333) · 0.90M ≈ 5ชม. 2.34% / สัปดาห์ 0.29% |
| B13 | ⚙️ cyolo | ai/serve + eval + loadgen | L · 3 | B02 | 4.5 | cyolo1 (ทำ) | 4.6–6.9 | ทำ: cyolo1 11.4 (U=0.034 F=0.01 S=0.754 S=0.35 L=0.667) · 3.00M ≈ 5ชม. 7.8% / สัปดาห์ 0.98% |
| B08 | ⚙️ cyolo | /results + override (G8) | M · 1.5 | B02, B05 | 3 | cyolo1 (ทำ) | 5.2–6.3 | ทำ: cyolo1 9.0 (U=0.034 F=0.005 S=0.715 S=0.233 L=0.667) · 1.50M ≈ 5ชม. 3.9% / สัปดาห์ 0.49% |
| **B06** | 🧠 yolo | ส่งชุด + Outbox + ขนาดภาพ (G1 G2 G3 G6) | L · 3 | B02, B03, B05 | 4.5 | yolo2 (ทำ) | 7.0–12.9 | ทำ: yolo2 19.3 (U=0.244 F=0.015 S=0.56 S=0.5 L=0.667) · 3.00M ≈ 5ชม. 7.8% / สัปดาห์ 0.98% |
| B09 | 🧠 yolo | /report + CSV + /telemetry | M · 1.5 | B02, B03, B05 | 3 | yolo2 (ทำ) | 10.0–12.9 | ทำ: yolo2 16.1 (U=0.244 F=0.008 S=0.521 S=0.333 L=0.667) · 1.50M ≈ 5ชม. 3.9% / สัปดาห์ 0.49% |
| **B14** | 🧠 yolo | รวม + ทดสอบ 3 คำสั่ง | M · 1.5 | B06, B07, B08, B09, B11, B12, B13 | 1.5 | yolo2 (ทำ) | 12.9–15.8 | ทำ: yolo2 19.7 (U=0.244 F=0.008 S=0.482 S=0.167 L=0.0) · 1.50M ≈ 5ชม. 3.9% / สัปดาห์ 0.49% |

## 4) Gantt แผน

![Gantt](gantt-plan.png)

## 5) รอบแจกงาน

| นาทีที่ | บล็อกที่เริ่ม |
|---|---|
| 0 | B01→cyolo1, B10→cyolo1 |
| 1.1 | B03→yolo2, B02→yolo2+cyolo1, B04→cyolo1, B11→yolo2 |
| 4.1 | B05→cyolo1, B12→yolo2 |
| 4.6 | B07→yolo2+cyolo1, B13→cyolo1 |
| 5.2 | B08→cyolo1 |
| 7 | B06→yolo2 |
| 10 | B09→yolo2 |
| 12.9 | B14→yolo2 |

## 6) สรุป

- บล็อก 14 · แจกได้ 14 · agent พร้อมกันสูงสุด 6/6
- เวลาประมาณ 15.8 นาที (แท่ง Gantt) · ไฟล์ผลของทีม: `/workspace/plans/shopsnap/app/`

ต่อไป: `dagplan.py export shopsnap` → `dagplan.py run shopsnap` → `dagplan.py report shopsnap`
