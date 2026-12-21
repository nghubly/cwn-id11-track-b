# SERVING · ShopSnap (C5)

> ผลจริง 2026-12-21 (load 13:27–13:59Z · failover 14:05Z) · ตัวเลขมาจาก `summary.json` (สร้างด้วย `ai/loadgen/summarize.py`) · `failover_timeline.json` · heartbeat เท่านั้น

| ค่า | |
|---|---|
| เครื่อง | RTX 3090 24 GB × 2 · instance `67116166` · ป้าย `hw-11b-26wzgy` |
| NGINX | 1.18.0 (Ubuntu 22.04 apt) · `least_conn` · `max_fails=1` · `fail_timeout=30s` · `proxy_next_upstream error timeout non_idempotent` · พอร์ต 8080 · API key |
| แบบที่ 1 (c1) | vLLM 1 replica GPU 0 พอร์ต 8001 · `--max-num-seqs 1` · [`nginx_c1.conf`](nginx_c1.conf) |
| แบบที่ 2 (c2) | vLLM 1 replica GPU 0 พอร์ต 8001 · `--max-num-seqs 256` (Continuous Batching) · [`nginx_c2.conf`](nginx_c2.conf) |
| แบบที่ 3 (c3) | vLLM 2 replica · GPU 0 พอร์ต 8001 · GPU 1 พอร์ต 8002 · `--max-num-seqs 256` · [`nginx.conf`](nginx.conf) |
| vLLM | 0.35.0 (torch 2.14 + CUDA 13.0) · `--enable-lora --lora-modules trained=adapter --max-lora-rank 16` · `--max-model-len 4096` · `--gpu-memory-utilization 0.90` |
| คำขอ | `stream: true` · `temperature` 0 · `max_tokens` 160 · `image_size` 384 · prompt เดียวกับ COMPARE |

## ความจุ (p95 `ttft_ms` ≤ 2,000 · p5 `speed_tps` ≥ 15.0 · error < 1% · warm-up 10 s + วัด 60 s · รอบที่ 1)

| แบบ | ความจุ (ผู้ใช้พร้อมกัน) | throughput (req/s) | `tokens_per_s` | p95 `ttft_ms` | p5 `speed_tps` | ขั้นแรกที่ไม่ผ่าน (เหตุ) |
|---|---|---|---|---|---|---|
| c1 | **4** | 3.45 | 112.6 | 965 | 131.1 | n=8 (p95 `ttft_ms` 2,133 > 2,000) |
| c2 | **128** | 80.40 | 2,672.2 | 800 | 26.3 | n=256 (p95 `ttft_ms` 2,163 · p5 `speed_tps` 10.4 < 15) |
| c3 | **128** | 146.63 | 4,884.6 | 383 | 45.4 | n=256 (p5 `speed_tps` 12.3 < 15) |

อัตราส่วน: c2 ÷ c1 = **32.0** · c3 ÷ c2 = **1.0** (throughput ที่ความจุ: c3 ÷ c2 = 1.82)

## Failover (N_f = max(1, ⌊ความจุ c3 × 0.5⌋) = 64 · หยุด GPU 1 พอร์ต 8002 ที่วินาทีที่ 30)

| ช่วง | คำขอ | error | `stream_broken` |
|---|---|---|---|
| [0, 30) | 3,033 | 0 | 0 |
| [30, 40) | 780 | 27 | 27 |
| [40, 90) | 122,390 | **121,239** | 0 |

ผล: **ไม่ผ่าน** (error ใน [40, 90) = 121,239 · ทั้งหมดเป็น HTTP 502 `no live upstreams`) · บรรทัด `nginx_error.log` ที่ต่อ 8002 ไม่ได้: `14:06:34 connect() failed (111) while connecting to upstream` (2 บรรทัด · ก่อนหน้านั้น 14:06:03 `upstream prematurely closed connection` ของคำขอที่ค้างบน 8002) · หน่วยความจำ GPU 1 ใน heartbeat ลดลงเมื่อ `14:06:05.949Z` (20,682 → 1 MB · 2.8 วินาทีหลังสั่งหยุด)

**สาเหตุที่ไม่ผ่าน:** วินาทีที่ 44 (`14:06:17`) การเชื่อมต่อหนึ่งไป GPU 0 ถูก reset (`recv() failed (104)` · keepalive connection ที่ vLLM ปิดขณะรับงานทั้งหมดที่ย้ายมาจาก GPU 1) · ด้วย `max_fails=1 fail_timeout=30s` NGINX จึงปิด GPU 0 ด้วยอีก 30 วินาทีทั้งที่ GPU 1 ดับอยู่แล้ว → ไม่เหลือ upstream → ตอบ 502 ทันทีทุกคำขอ และ loadgen ส่งซ้ำได้เร็วมากจึงนับได้กว่า 1.2 แสนครั้ง · รอบแรกเป็นรอบที่นับ (README) จึงไม่ได้รันซ้ำ

**แก้แล้วใน repo (ไม่ได้รันซ้ำบน GPU):** `nginx.gpu.conf` · `nginx_c1.conf` · `nginx_c2.conf` → `max_fails=3 fail_timeout=10s` + `proxy_next_upstream_tries 2` — error ครั้งเดียวไม่ปิด upstream ที่เหลืออยู่ตัวเดียว และคำขอที่ล้มลองตัวถัดไปได้ไม่เกิน 2 ครั้ง (ไฟล์ใน `results/serving/` คงเป็นค่าที่ใช้จริงตอนวัด) · ทดสอบแบบจำลอง `app/ai/tests/test_nginx_failover.py` (Docker · ผ่าน 2 / 2): เล่นเหตุการณ์ซ้ำกับ conf จริง — ค่าใหม่ GPU 0 ยังตอบ 200 ครบ 20 / 20 หลังถูก reset 1 ครั้ง · ค่าเดิม `max_fails=1` ตอบ 502 ทั้ง 20 เหมือนวันจริง

## วิเคราะห์ (อ้างตัวเลข ≥ 2 ค่าจาก `summary.json` หรือ heartbeat)

- Continuous Batching (c1 → c2): ความจุ 4 → 128 ผู้ใช้ (×32) · ที่ n=4 c1 ได้ 3.45 req/s (112.6 tok/s) แต่ c2 ได้ 10.97 req/s (365.8 tok/s) · c1 ตอบได้ทีละคำขอ คิวจึงโตจน p95 `ttft_ms` เกิน 2,000 ที่ n=8 ส่วน c2 รวมหลายคำขอเป็น batch เดียว p95 `ttft_ms` ที่ n=128 ยังแค่ 800
- 2 GPU (c2 → c3): ความจุเท่ากัน (128) แต่ throughput ที่ n=128 เพิ่มจาก 80.4 → 146.6 req/s (×1.82) และ p5 `speed_tps` จาก 26.3 → 45.4 · ทั้งคู่ตกที่ n=256 จึงเห็นความต่างที่ความเร็วต่อคำขอมากกว่าตัวเลขความจุ (ขั้นถัดไปคือ ×2 ของ n)
- คอขวด: decode ของ batch ใหญ่ — p5 `speed_tps` ของ c2 ลดจาก 130.6 (n=1) → 26.3 (n=128) → 10.4 (n=256) เพราะทุกคำขอใน batch แบ่งรอบ decode เดียวกัน · c3 ที่ n=512 มี error 1.38% จาก NGINX `Too many open files` (1,693 บรรทัดใน `nginx_error.log`) เพราะ body ของภาพถูกพักเป็นไฟล์ชั่วคราว → ควรเพิ่ม `worker_rlimit_nofile` และ `client_body_buffer_size`
