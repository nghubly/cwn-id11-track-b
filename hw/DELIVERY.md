# DELIVERY · ShopSnap (ข้อ 4 · แทร็ก B · `hw-11b-26wzgy`)

> [!NOTE]
> ส่วนที่ทำได้ในโหมดจำลองเติมครบแล้ว (ระยะ A · B · D) · ช่องที่เขียนว่า **รอเครื่องเช่า** จะเติมหลังรันระยะ M · C · E บน Vast.ai ตาม [docs/RUNBOOK-GPU.md](docs/RUNBOOK-GPU.md)
> ข้อสรุปท้ายเอกสารสรุปได้ก็ต่อเมื่อทุกช่องมีผลจริงแล้ว

## 1 · สรุปผู้บริหาร

| ด้าน | สถานะ | หลักฐาน |
|---|---|---|
| ฟังก์ชันเว็บ (โหมดจำลอง) | Test Case **91 / 91 ผ่าน** · ★ ขั้นต่ำ 22 / 22 · G1–G12 · R1–R4 100% | [test/TEST-REPORT.md](test/TEST-REPORT.md) |
| ความสามารถของชุดทดสอบ | `BUG_MODE=1` จับบั๊กลับได้ **3 / 3** (R1 · R4 · G6) | [test/BUG-HUNT.md](test/BUG-HUNT.md) |
| แผนทดสอบ | ตรวจไขว้โดย Codex `cyolo1` · ข้อสูง 1 · กลาง 3 · ต่ำ 1 แก้ครบ | [test/PLAN-REVIEW.md](test/PLAN-REVIEW.md) |
| ทีม agent สร้างระบบ | 14 / 14 บล็อก · 3 บัญชี (Claude 2 · Codex 1) | [plan/REPORT.md](plan/REPORT.md) · [agent-team/](agent-team/) |
| ความแม่นยำของโมเดล (Qwen3-VL-2B + LoRA) | **รอเครื่องเช่า** · เป้า `acc_mean` ≥ 62.0 และดีกว่า Baseline ≥ 3.0 | [results/train/COMPARE.md](results/train/COMPARE.md) |
| Serving · ความจุ · Failover | **รอเครื่องเช่า** · SLO p95 `ttft_ms` ≤ 2,000 · p5 `speed_tps` ≥ 15.0 · error < 1% | [results/serving/SERVING.md](results/serving/SERVING.md) |
| เว็บต่อ GPU จริง (C1) | **รอเครื่องเช่า** | [results/deploy/E2E.md](results/deploy/E2E.md) |
| ค่าใช้จ่าย | **รอเครื่องเช่า** | [results/cost.md](results/cost.md) |

## 2 · User Story → Requirement → Test Case → ผล

ผลจากรอบสุดท้าย (`BUG_MODE=0` · 2026-12-17 · [ผลรายข้อ](test/TEST-REPORT.md#ผลรายข้อ-รอบ-4)) · Requirement ตาม [REQUIREMENTS ส่วน 4](docs/REQUIREMENTS.md) · ✅ = ผ่านทุกข้อในแถว

| User Story | ระดับ | Requirement | Test Case | ผล |
|---|---|---|---|---|
| US-01 เข้าสู่ระบบ | Must | FR-01 · FR-10 · G12 · NFR-05 | TC-AUTH-1 – 3 · TC-SEC-1 · TC-G12-1 – 5 | ✅ 9 / 9 |
| US-02 ส่งเป็นชุด 1–30 | Must | FR-02 · FR-03 · G1 | TC-G1-1 – 5 | ✅ 5 / 5 |
| US-03 ตรวจชนิดและขนาดไฟล์ | Must | FR-02 · G2 | TC-G2-1 – 6 | ✅ 6 / 6 |
| US-04 ชุดด่วน | Must | FR-02 · FR-03 · G3 | TC-G3-1 – 4 | ✅ 4 / 4 |
| US-05 ลำดับ 4 : 1 | Must | FR-04 · G4 | TC-G4-1 – 3 · TC-EXP-1 | ✅ 4 / 4 |
| US-06 คิวล้น 429 | Must | FR-02 · FR-09 · G6 | TC-G6-1 – 8 · TC-EXP-2 | ✅ 9 / 9 |
| US-07 ลองซ้ำ 3 ครั้ง | Must | FR-04 · FR-12 · G5 | TC-G5-1 · TC-G5-5 (+ unit TC-G5-2 – 4 ใน `web/tests`) | ✅ 2 / 2 |
| US-08 หมวด เพศ สี คำบรรยาย | Must | FR-04 · FR-05 · FR-14 · G5 · NFR-02 | โหมดจำลอง: TC-MOCK-1 – 4 · TC-AI-1 · โมเดลจริง: M3 · C2 | ✅ 5 / 5 · โมเดลจริง **รอเครื่องเช่า** |
| US-09 ความมั่นใจของหมวดหมู่ | Must | FR-05 · R1 · G7 | TC-R1-1 – 7 | ✅ 7 / 7 |
| US-10 ความยาวคำบรรยาย | Must | FR-05 · R2 | TC-R2-1 – 7 | ✅ 7 / 7 |
| US-11 Personal Care | Must | FR-05 · R3 · G7 | TC-R3-1 – 4 | ✅ 4 / 4 |
| US-12 รูปเล็กเกิน + ลำดับสถานะ | Must | FR-02 · FR-05 · R4 · G7 | TC-R4-1 – 4 · TC-PRI-1 – 4 | ✅ 8 / 8 |
| US-13 ดูผลร้านตัวเอง | Must | FR-06 · FR-10 · G12 | TC-G12-1 · TC-G12-2 | ✅ 2 / 2 |
| US-14 แก้ผล | Must | FR-07 · FR-10 · G8 · G12 | TC-G8-1 – 5 | ✅ 5 / 5 |
| US-15 รายงานรายวัน | Must | FR-08 · G9 · G10 · G12 | TC-G9-1 – 5 · TC-G10-1 – 3 | ✅ 8 / 8 |
| US-16 CSV | Must | FR-08 · G11 | TC-G11-1 | ✅ 1 / 1 |
| US-17 หน้าสถานะระบบ | Must | FR-09 · FR-10 · G12 · NFR-03 | TC-NGX-1 · TC-NGX-2 | ✅ 2 / 2 |
| US-18 ความแม่นยำ | Must | FR-14 · FR-15 · R1–R4 · NFR-02 · NFR-07 | โหมดจำลอง: TC-AI-1 · TC-AI-2 · TC-DASH-1 · โมเดลจริง: M3 · C2 (ชุดลับ 200 ภาพ) | ✅ 3 / 3 · โมเดลจริง **รอเครื่องเช่า** |
| US-19 ตอบไว ไหลต่อเนื่อง | Should | FR-04 · FR-15 · NFR-01 · NFR-04 | TC-NGX-5 (สตรีมผ่าน NGINX) · C3 ความจุ c1 · c2 · c3 | ✅ 1 / 1 (จำลอง) · GPU **รอเครื่องเช่า** |
| US-20 Failover + API key | Should | FR-04 · FR-12 · FR-15 · NFR-03 · NFR-05 | TC-NGX-2 · TC-NGX-3 · TC-NGX-4 · C4 Failover บน GPU | ✅ 3 / 3 (จำลอง) · GPU **รอเครื่องเช่า** |
| US-21 แสดงป้ายและคำบรรยาย | Could | FR-05 · FR-06 | TC-MOCK-2 · ส่วน 2 ทุกข้อตรวจหมวด · conf · ขนาดภาพในแถว | ✅ |

ทุกเรื่อง Must (US-01 – US-18) มี Test Case ที่มีรหัสและผ่านในโหมดจำลอง

## 3 · ผล Serving (รอเครื่องเช่า)

| ค่า | c1 (GPU 0 · `max-num-seqs 1`) | c2 (GPU 0 · Continuous Batching) | c3 (2 GPU · `least_conn`) |
|---|---|---|---|
| ความจุ (ผู้ใช้พร้อมกันที่ผ่าน SLO) | | | |
| p95 `ttft_ms` ที่ความจุ | | | |
| p5 `speed_tps` ที่ความจุ | | | |
| `tokens_per_s` ที่ความจุ | | | |

| Failover (N_f = ___) | [0, 30) | [30, 40) | [40, 90) | ผ่าน |
|---|---|---|---|---|
| error · `stream_broken` | | | | |

ค่ามาจาก `results/serving/summary.json` และ [SERVING.md](results/serving/SERVING.md)

## 4 · สิ่งที่ยังไม่ผ่านหรือยังไม่ได้วัด

| รายการ | สถานะ | แผน |
|---|---|---|
| ระยะ M (M1–M4) · C (C1–C5) · E1 ค่าใช้จ่าย · teardown | ยังไม่ได้รัน (ต้องเช่าเครื่อง) | [docs/RUNBOOK-GPU.md](docs/RUNBOOK-GPU.md) ส่วน 0–8 · สคริปต์ทุกตัวซ้อมแบบไม่มี GPU ผ่านแล้ว (TC-AI-1 · TC-AI-2 · TC-DASH-1 · `capture.mjs` · `backcheck.mjs` · `gpu-scenes.mjs` 3 ฉาก) |
| GitHub repo + branch `evidence-live` | ✅ สร้างและ push แล้ว (2026-12-18) | [github.com/nghubly/cwn-id11-track-b](https://github.com/nghubly/cwn-id11-track-b) · `evidence-live` มี `evidence/live/TAG` |
| ชื่อ · รหัสพนักงานใน `submission.json` และ README | ✅ เติมแล้ว | README.md · submission.json |

ไม่มี Test Case ที่ไม่ผ่านค้างในรอบสุดท้าย

## 5 · ข้อสรุป

| Exit Criteria (TEST-PLAN ส่วน 5) | ผล |
|---|---|
| EC-1 · ★ 22 / 22 | ✅ |
| EC-2 · ทั้งแผน ≥ 95% · ไม่มี `เว็บผิด` ในกลุ่ม ★ | ✅ 91 / 91 |
| EC-3 · ข้อไม่ผ่านจัดประเภทครบ | ✅ 4 / 4 (สคริปต์ผิดทั้งหมด) |
| EC-4 · GIF ทุก TC ≤ 3 MB | ✅ 91 ไฟล์ · ใหญ่สุด 1.6 MB · รวม 54.1 MB |
| EC-5 · `/api/health` ≤ 600 วินาที | ✅ 73–75 วินาที |
| EC-6 · `BUG_MODE=1` จับได้ ≥ 2 / 3 | ✅ 3 / 3 |

**เว็บ (โหมดจำลอง): ส่งมอบได้** ตาม Exit Criteria ครบ 6 ข้อ

**ทั้งระบบ:** รอผลระยะ M · C · E บนเครื่องเช่า ข้อสรุปสุดท้ายจะเติมเมื่อ COMPARE.md · SERVING.md · E2E.md · cost.md มีค่าจริง โดยเทียบกับเกณฑ์คุณภาพ (`acc_mean` ≥ 62.0 · ดีกว่า Baseline ≥ 3.0) และ SLO ของ PROBLEM ส่วน 7–8

## 6 · ตรวจก่อน push

- [ ] `git ls-files | grep -Ei '\.env$|profile|api_key\.conf$|token'` ต้องว่าง (มีได้แค่ `.env.example` · `api_key.conf.example`)
- [ ] `git grep -nE 'ghp_|github_pat_|sk-ant-|hf_[A-Za-z0-9]{20}'` ต้องว่าง
- [ ] ภาพ · วิดีโอ เบลออีเมล · ยอดเงิน · API key แล้ว
- [ ] ไม่มีภาพจาก hidden_eval ใน repo (มีแค่ `results/quality/manifest.csv`)
- [ ] `results/train/weights/` ไม่อยู่ใน git (แนบใน Release `hw-final` เป็น `adapter.tar.gz`)
