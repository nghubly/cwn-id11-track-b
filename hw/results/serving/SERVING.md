# SERVING · ShopSnap (C5)

> โครงร่าง · ตัวเลขมาจาก `summary.json` (สร้างด้วย `ai/loadgen/summarize.py`) · `failover_timeline.json` · heartbeat เท่านั้น

| ค่า | |
|---|---|
| เครื่อง | ___ × 2 · instance ___ · ป้าย `hw-11b-26wzgy` |
| NGINX | ___ · `least_conn` · `max_fails=1` · `fail_timeout=30s` · `proxy_next_upstream error timeout non_idempotent` · พอร์ต 8080 · API key |
| แบบที่ 1 (c1) | vLLM 1 replica GPU 0 พอร์ต 8001 · `--max-num-seqs 1` · [`nginx_c1.conf`](nginx_c1.conf) |
| แบบที่ 2 (c2) | vLLM 1 replica GPU 0 พอร์ต 8001 · `--max-num-seqs 256` (Continuous Batching) · [`nginx_c2.conf`](nginx_c2.conf) |
| แบบที่ 3 (c3) | vLLM 2 replica · GPU 0 พอร์ต 8001 · GPU 1 พอร์ต 8002 · `--max-num-seqs 256` · [`nginx.conf`](nginx.conf) |
| vLLM | ___ · `--enable-lora --lora-modules trained=adapter --max-lora-rank ___` · `--max-model-len 4096` · `--gpu-memory-utilization 0.90` |
| คำขอ | `stream: true` · `temperature` 0 · `max_tokens` 160 · `image_size` ___ · prompt เดียวกับ COMPARE |

## ความจุ (p95 `ttft_ms` ≤ 2,000 · p5 `speed_tps` ≥ 15.0 · error < 1% · warm-up 10 s + วัด 60 s · รอบที่ 1)

| แบบ | ความจุ (ผู้ใช้พร้อมกัน) | throughput (req/s) | `tokens_per_s` | p95 `ttft_ms` | p5 `speed_tps` | ขั้นแรกที่ไม่ผ่าน (เหตุ) |
|---|---|---|---|---|---|---|
| c1 | | | | | | |
| c2 | | | | | | |
| c3 | | | | | | |

อัตราส่วน: c2 ÷ c1 = ___ · c3 ÷ c2 = ___

## Failover (N_f = max(1, ⌊ความจุ c3 × 0.5⌋) = ___ · หยุด GPU 1 พอร์ต 8002 ที่วินาทีที่ 30)

| ช่วง | คำขอ | error | `stream_broken` |
|---|---|---|---|
| [0, 30) | | | |
| [30, 40) | | | |
| [40, 90) | | | |

ผล: ___ (ผ่านเมื่อ error ใน [40, 90) = 0) · บรรทัด `nginx_error.log` ที่ต่อ 8002 ไม่ได้: ___ · หน่วยความจำ GPU 1 ใน heartbeat ลดลงเมื่อ ___

## วิเคราะห์ (อ้างตัวเลข ≥ 2 ค่าจาก `summary.json` หรือ heartbeat)

- Continuous Batching (c1 → c2): ___
- 2 GPU (c2 → c3): ___
- คอขวด: ___ (เช่น `ttft_ms` โตเพราะ prefill ของภาพ · `speed_tps` ลดลงเมื่อ batch ใหญ่ · GPU util / หน่วยความจำจาก heartbeat)
