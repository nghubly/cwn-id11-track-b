# RUNBOOK · วันเช่า GPU (แทร็ก B · ShopSnap · `hw-11b-26wzgy`)

ลำดับงานตั้งแต่ก่อนเช่าจนลบเครื่อง · ทุกบล็อกคัดลอกไปรันได้ · อ้างอิง README โจทย์กลาง: ระยะ M · C · E · "การวัดคุณภาพบนชุดวัดผลลับ" · "การวัด Serving" · "ระบบหลักฐาน" ขั้นที่ 1–7 · ไฟล์โจทย์ [PROBLEM.md](PROBLEM.md) ส่วน 2–3 · 6–8 · 10

| ค่า | |
|---|---|
| nonce | `26wzgy4vof17` · SEED `3029170927` |
| ป้ายเครื่อง / label ของ instance | `hw-11b-26wzgy` · `--examinee 11b` |
| repo | `cwn-id11-track-b` · branch `main` และ `evidence-live` |
| เครื่อง | 1 โหนด × 2 GPU (แนะนำ RTX 4090 / 3090 24 GB) · image `pytorch/pytorch:<รุ่น>-cuda12.x-cudnn9-runtime` (**ห้าม** `vastai/pytorch`) · disk ≥ 60 GB (โมเดล + Dataset + checkpoint + ล็อก) |
| โมเดล | `Qwen/Qwen3-VL-2B-Instruct` + LoRA (`train.py`) · `max_tokens` 160 · `image_size` 384 · `temperature` 0 |
| เวลาโดยประมาณ | setup 25 นาที · train ≤ 60 · eval ≤ 60 · serve + C1 15 · load 40–80 · failover 5 · teardown 15 → **ประมาณ 4–4.5 ชั่วโมง** |

สคริปต์ที่ใช้ (อยู่ใน `hw/app/` ทั้งหมด · ซ้อมแบบไม่มี GPU ผ่านแล้ว: TC-AI-1 · TC-AI-2 · TC-DASH-1 · TC-NGX-1..5 · `capture.mjs --dry-run` · `backcheck.mjs --dry-run` · `gpu-scenes.mjs` ทั้ง 3 ฉากกับระบบจำลอง)

| สคริปต์ | ช่วง | ทำอะไร |
|---|---|---|
| `ai/train/prepare_data.py` | setup | ดึงแถว 1,000–9,999 → `split.json` · `labels.json` · `DATA-CARD.md` |
| `ai/train/prompt.py` | setup | `labels.json` → `prompt.md` · `system_prompt.txt` (prompt เดียวใช้ทุกที่) |
| `ai/train/train.py` | train | LoRA ≤ 60 นาที → `train-log.csv` · `val-log.csv` · `train-config.json` · `adapter/` · `weights/adapter.tar.gz` · `curves.png` · `model-card.json` |
| `ai/serve/cluster.sh c1\|c2\|c3\|stop-gpu N\|kill-gpu N` | eval → teardown | vLLM พอร์ต 8001 (GPU 0) · 8002 (GPU 1) + NGINX 8080 · แต่ละ vLLM เป็น process group ของตัวเอง หยุดทั้งกลุ่มรวม `EngineCore` · `stop-gpu` รอ drain ≤ 10 วินาที · `kill-gpu` SIGKILL ทันที (ใช้ตอน failover) |
| `ai/eval/run_eval.py` | eval | val × 2 โมเดล → `val_predictions.jsonl` · ชุดลับ × 2 → `baseline_predictions.jsonl` · `predictions.jsonl` |
| `ai/eval/metrics.py` | eval | `acc_*` บน validation (ใช้เติม COMPARE.md) |
| `ai/loadgen/loadgen.py` · `summarize.py` | load · failover | `loadgen_raw.jsonl` · `failover_timeline.json` · `summary.json` |
| `dashboard/feed.py` (เครื่องเช่า) · `capture.mjs` (เครื่องเรา) | train · eval | Live Training Dashboard 4 ช่อง · ภาพ timelapse `train_NNNN.jpg` · `eval_NNNN.jpg` ส่งขึ้นเครื่องเช่าทันที |
| `e2e/gpu-scenes.mjs e2e\|load\|failover` (เครื่องเรา) | serve · load · failover | อัด `gpu-e2e.gif` · `gpu-load.gif` · `gpu-failover.gif` พร้อมตรวจว่าภาพเห็นสิ่งที่โจทย์กำหนด (ไม่ผ่าน = exit 1) · ฉาก e2e พิมพ์แถวของ E2E.md · ฉาก failover สั่ง `loadgen --failover` ผ่าน ssh เอง จึงตัดวินาทีที่ 25–45 ได้ตรง |
| `dashboard/backcheck.mjs` (เครื่องเรา) | หลังลบเครื่อง | `vast_backcheck.mp4`: Billing (ไฮไลต์แถวของ instance ยอดของแถวนั้นไม่เบลอ) → Instances ว่าง · นาฬิกา UTC + nonce · เบลอทั้งหน้าจนกว่าจะเบลอข้อมูลลับครบ และเบลอซ้ำทุกครั้งที่หน้าเปลี่ยน |

---

## 0 · ก่อนวันเช่า (เครื่องเรา · ทำครั้งเดียว)

> [!IMPORTANT]
> ขั้นนี้ต้อง **สร้าง repo บน GitHub ก่อนวันเช่า** (recorder ต้อง push `evidence-live` ระหว่างรัน) · ต่างจากที่ตกลงไว้ว่าจะ push ครั้งเดียวตอนจบ → ต้องตัดสินใจก่อนเช่า: push `main` ตอนนี้ หรือสร้าง repo ว่างไว้แล้ว push เฉพาะ `evidence-live`

1. ตรวจว่าไม่มีค่าลับก่อน push (ดู DELIVERY ส่วน 6) แล้วสร้าง repo `cwn-id11-track-b`
2. สร้าง `evidence-live` แบบไม่มีประวัติร่วม แล้ว push 1 ครั้ง
   ```bash
   git switch --orphan evidence-live
   mkdir -p evidence/live && echo "hw-11b-26wzgy" > evidence/live/TAG
   git add evidence/live/TAG && git commit -m "evidence-live: init" && git push -u origin evidence-live
   git switch main
   ```
3. Fine-grained token `hw-evidence-11b` · 7 วัน · เฉพาะ repo นี้ · Contents: Read and write → เก็บนอก repo (**ห้าม commit**)
4. ล็อกอิน Vast.ai ใน profile ของ capture.mjs (อยู่นอก repo: `~/.shopsnap-capture/profile` · ห้ามคัดลอกขึ้นเครื่องเช่า)
   ```powershell
   cd hw/app/e2e; npm ci; npx playwright install chromium; pip install imageio-ffmpeg   # dashboard ใช้ Playwright ของ e2e
   cd ../dashboard
   node capture.mjs --login          # ล็อกอินในหน้าต่างที่เปิด แล้วปิดหน้าต่าง
   node capture.mjs --dry-run        # ต้องจบด้วย [dry-run] OK · timelapse frames train_0001..
   node backcheck.mjs --dry-run      # ต้องจบด้วย [dry-run] OK (ข้อมูลลับเบลอครบทุกจุดตรวจ · ยอดของ instance อ่านได้)
   ```
5. เติมเงิน Vast.ai · เลือก offer 2 GPU (ดู `dph_total` + ค่า disk) · สุ่ม `AI_API_KEY` ใหม่สำหรับวันนั้น (เช่น `openssl rand -hex 24`)
6. เตรียมไฟล์บนเครื่องเรา: `t0_kit/recorder.py` (ตรวจ sha256) · `t0_kit/hidden_eval/hidden_eval_p04_shopsnap.zip` · แอปพลิเคชันใน `hw/app/`
7. แตกชุดลับไว้**นอก repo** สำหรับฉาก C1: `Expand-Archive <t0_kit>\hidden_eval\hidden_eval_p04_shopsnap.zip -DestinationPath $HOME\hw-hidden-b` (แยกจากแทร็ก A ที่ใช้ `hw-hidden-a`) → `$HOME\hw-hidden-b\hidden_eval`

## 1 · เปิดเครื่อง + recorder (ขั้นที่ 2)

```bash
# เครื่องเรา: เช่าด้วยสกิล vastai · label = hw-11b-26wzgy · เก็บ instance json แล้วลบค่าลับ (extra_env · jupyter_token · onstart · ssh_key)
vastai show instance <id> --raw > vast_instance_start.json
# ส่งโค้ดและชุดลับขึ้นเครื่อง (ไม่ส่ง .env · ไม่ส่ง profile ของ Vast.ai · ไม่ส่ง node_modules)
tar --exclude=node_modules --exclude=.next --exclude=.env --exclude=logs -czf app.tgz -C hw app
scp -P <port> app.tgz t0_kit/recorder.py t0_kit/hidden_eval/hidden_eval_p04_shopsnap.zip vast_instance_start.json root@<host>:~/
```

```bash
# เครื่องที่เช่า
sha256sum recorder.py        # ต้องได้ 954d3c36115e00a9f0d90f5f1024283e3d6addc6126e3ac0ead50517545d4f3a
mkdir -p ~/hw && tar -xzf app.tgz -C ~/hw && unzip -q hidden_eval_p04_shopsnap.zip -d ~/hw   # → ~/hw/hidden_eval/manifest.csv
cat > ~/hw/env.sh <<'EOF'
export NONCE=26wzgy4vof17 SEED=3029170927 HW_TAG=hw-11b-26wzgy AI_API_KEY=<คีย์ของวันนี้>
EOF
chmod 600 ~/hw/env.sh && source ~/hw/env.sh
export GH_EVIDENCE_TOKEN=github_pat_...      # เฉพาะ shell นี้ · ไม่เขียนลงไฟล์
git clone --branch evidence-live --single-branch https://x-access-token:${GH_EVIDENCE_TOKEN}@github.com/nghubly/cwn-id11-track-b.git ~/evidence
mkdir -p ~/hw/results ~/hw/dashboard ~/evidence/evidence/live/timelapse/frames && echo setup > ~/hw/PHASE
nohup python3 recorder.py --nonce "$NONCE" --examinee 11b --repo ~/evidence --watch ~/hw/results --phase-file ~/hw/PHASE > ~/recorder.log 2>&1 < /dev/null &
echo $! > ~/recorder.pid      # ห้ามเขียนเป็น `cd ~ && nohup ... &` (ได้ pid ของ subshell · kill ตอน teardown ไม่โดน recorder)
mv ~/vast_instance_start.json ~/evidence/evidence/live/
python3 -c "import torch;print(torch.cuda.is_available(), torch.cuda.device_count())"    # ต้องได้ True 2
```

ทุก shell ใหม่บนเครื่องเช่า: `source ~/hw/env.sh` ก่อนรันสคริปต์ (`gpu-scenes.mjs failover` ก็ `source` ไฟล์นี้ผ่าน ssh) · ไฟล์อยู่นอก `~/hw/results` จึงไม่เข้า heartbeat

## 2 · setup (M1)

```bash
apt-get update && apt-get install -y nginx ffmpeg unzip build-essential   # build-essential: Triton คอมไพล์ kernel ด้วย gcc (image แบบ runtime ไม่มี)
pip install vllm peft accelerate datasets pillow "brotli>=1.2"   # brotli 1.1 ทำให้ดาวน์โหลดจาก HF ล้ม (process() takes no keyword arguments)
nginx -v && vllm --version
cd ~/hw/app/ai/train
python3 prepare_data.py            # split.json · labels.json · DATA-CARD.md (8,000 + 1,000)
python3 prompt.py                  # prompt.md · system_prompt.txt
python3 train.py --steps 1 --batch-size 4 --grad-accum 4   # ซ้อม (→ ~/hw/work/train/rehearsal-steps1/ นอก results · ล้มกลางทางให้ลบโฟลเดอร์นี้ก่อนรันซ้ำ)
python3 train.py --check-adapter ~/hw/work/train/rehearsal-steps1/adapter
printf 'map $http_authorization $api_key_valid { default 0; "Bearer %s" 1; }\n' "$AI_API_KEY" > ~/hw/app/nginx/api_key.conf
nohup python3 ~/hw/app/dashboard/feed.py > ~/feed.log 2>&1 < /dev/null &      # dashboard 127.0.0.1:8765
nvidia-smi                         # GPU ว่างทั้ง 2 ใบก่อนเทรน (ไม่มี VLLM::EngineCore ค้าง)
```

เครื่องเรา: เปิด tunnel ค้างไว้ทั้งวัน แล้วเปิด capture ไว้ก่อนสั่ง train

```powershell
# วนต่อใหม่อัตโนมัติ: tunnel แบบครั้งเดียวหลุดจากเน็ตกระตุก (2026-12-21 · timelapse ค้าง 30 ภาพ)
while ($true) { ssh -N -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -o ExitOnForwardFailure=yes -L 8765:127.0.0.1:8765 -L 18080:127.0.0.1:8080 -p <port> root@<host>; Start-Sleep 3 }
cd hw/app/dashboard
node capture.mjs --phase train --ssh root@<host> --ssh-port <port>
```

capture ส่ง `vast.jpg` ขึ้นช่อง 1 ทุก 20 วินาทีทันที แต่**ยังไม่จับภาพ timelapse** จนกว่า `~/hw/PHASE` จะเป็น `train` (อ่านผ่าน feed `/api/state` · K15 ภาพทุกภาพต้องอยู่ในช่วง) และหยุดเองเมื่อ PHASE เปลี่ยนไป · ภาพละ ≤ 85 KB เพื่อให้ภาพทั้งหมดรวม ≤ 30 MB

ตรวจภาพแรก (`~/.shopsnap-capture/frames/latest-vast.jpg` ตอนนี้ · `train_0001.jpg` หลังขั้นที่ 3 เริ่ม): อีเมล ยอดเงิน และ API key เบลอครบ · ช่อง 1 ของ dashboard เห็นหน้า Vast.ai

## 3 · train (M2 · ≤ 60 นาที)

```bash
echo train > ~/hw/PHASE
cd ~/hw/app/ai/train && python3 train.py --batch-size 4 --grad-accum 4 2>&1 | tee ~/train.out; echo eval > ~/hw/PHASE   # งบ 50 นาที (สูงสุด 60) · ปิดช่วง train ทันทีที่จบ (K5)
ls -la ~/hw/results/train/ ~/hw/results/train/weights/                # adapter/ · weights/adapter.tar.gz · model-card.json · curves.png
python3 train.py --check-adapter ~/hw/results/train/adapter
```

ต้องพิมพ์ `train.py ...; echo eval > ~/hw/PHASE` เป็นบรรทัดเดียว เพื่อให้ช่วง `train` จบพร้อมการเทรนแม้เราจะสั่งขั้นต่อไปช้า · `capture.mjs --phase train` เห็น PHASE เปลี่ยนแล้วหยุดเอง · `adapter.tar.gz` ต้องอยู่ใน `results/train/weights/` ก่อน teardown (K5)

## 4 · eval (M3 · C2 · ≤ 60 นาที)

เครื่องเรา (PHASE เป็น `eval` แล้วจากขั้นที่ 3 จึงเริ่มจับภาพทันที):

```powershell
node capture.mjs --phase eval --ssh root@<host> --ssh-port <port>
```

```bash
bash ~/hw/app/ai/serve/cluster.sh c3                               # vLLM 2 ตัว + NGINX nginx.gpu.conf
# รอจนทั้ง 2 upstream โหลด adapter แล้ว (ประมาณ 1–3 นาที)
for p in 8001 8002; do until curl -sf 127.0.0.1:$p/v1/models | grep -q '"trained"'; do sleep 5; done; echo "GPU port $p ready"; done
curl -s -o /dev/null -w '%{http_code}\n' -X POST 127.0.0.1:8080/v1/chat/completions      # ไม่มีคีย์ → 401
cd ~/hw/app/ai/eval
python3 run_eval.py --set val    --model baseline
python3 run_eval.py --set val    --model trained
python3 run_eval.py --set hidden --model baseline                  # → quality/baseline_predictions.jsonl
python3 run_eval.py --set hidden --model trained                   # → quality/predictions.jsonl
python3 metrics.py ~/hw/results/train/val_predictions.jsonl        # เก็บผลไว้เติม COMPARE.md
wc -l ~/hw/results/quality/*.jsonl                                 # 200 บรรทัดต่อไฟล์
```

ห้ามส่งซ้ำรายการที่ error (บันทึก `error` และ `answer: null` ตามที่สคริปต์เขียน) · หยุด `capture.mjs` หลังจบ

## 5 · serve + C1 (เว็บบนเครื่องเราต่อ GPU)

```bash
echo serve > ~/hw/PHASE                                            # c3 ยังเปิดอยู่จากช่วง eval
```

เครื่องเรา (tunnel 18080 → NGINX 8080 ของเครื่องเช่า):

```powershell
cd hw/app
# .env: AI_MODE=gpu · AI_BASE_URL=http://host.docker.internal:18080 · AI_API_KEY=<คีย์ของวันนี้> · AI_MODEL=trained
#       VAST_INSTANCE_ID=<id> · GIT_COMMIT=<sha สั้นของ main> · ENABLE_TEST_API=0 · BUG_MODE=0
docker compose up -d --build
```

```powershell
cd hw/app/e2e
node gpu-scenes.mjs e2e --hidden $HOME\hw-hidden-b\hidden_eval --ssh root@<host> --ssh-port <port>
```

สคริปต์หา 10 รายการแรกของ `ORDER` (`sha256("26wzgy4vof17:" + id)` เหมือน `run_eval.py`) · `staff1` ส่งเป็นชุดเดียวผ่าน `/submit` → `/results` จนครบสถานะสุดท้าย → `admin1` เปิด `/telemetry` ที่ 2 กลุ่ม `up` → `evidence/gif/gpu-e2e.gif`

- ตรวจเอง: ทั้ง 10 แถวมี `request_id` · ตอบโดยทั้ง `:8001` และ `:8002` · `/telemetry` up ทั้ง 2 กลุ่ม · ทุก `request_id` พบใน `nginx_access.log` ของเครื่องเช่า (ผ่าน ssh)
- คัดลอกตารางที่พิมพ์ออกมา (และ `<work>/gpu-e2e-rows.md`) ไปเติม [`results/deploy/E2E.md`](../results/deploy/E2E.md) · เปิด GIF ดูว่า `build-stamp` เห็นป้าย · `gpu` · commit · instance id · เวลา UTC

## 6 · load (C3)

```bash
echo load > ~/hw/PHASE
cd ~/hw/app/ai
for c in c1 c2 c3; do
  bash serve/cluster.sh $c
  ports=8001; [ $c = c3 ] && ports="8001 8002"
  for p in $ports; do until curl -sf 127.0.0.1:$p/v1/models | grep -q '"trained"'; do sleep 5; done; done
  python3 loadgen/loadgen.py --config $c 2>&1 | tee -a ~/load.out    # 1,2,4,…,512 · หยุดเมื่อไม่ผ่าน SLO 2 ขั้นติด
done
cp ~/hw/app/nginx/nginx.gpu.conf ~/hw/results/serving/nginx.conf
cp ~/hw/app/nginx/nginx_c1.conf ~/hw/app/nginx/nginx_c2.conf ~/hw/results/serving/
python3 loadgen/summarize.py --print
```

ทันทีที่ loadgen ของ **c3** เริ่ม (ขั้นแรก ๆ ที่ผู้ใช้น้อย ระบบยังเหลือที่ว่างมาก งานของเว็บจึงไม่ทำให้ขั้นนั้นตก SLO) รันบนเครื่องเรา:

```powershell
cd hw/app/e2e; python fixtures/make_fixtures.py   # ครั้งแรกเท่านั้น: สร้าง fixtures/files (gitignore) ไม่งั้น load ล้ม ENOENT
node gpu-scenes.mjs load       # เว็บส่งชุด 30 รูปต่อเนื่อง 10 วินาที แล้วอัด /telemetry 20 วินาที → gpu-load.gif
```

**หน้า `/telemetry` นับเฉพาะคำขอที่เว็บส่งเอง** (DESIGN 6.5) สคริปต์จึงป้อนงานผ่านเว็บเอง และ exit 1 ถ้าตัวนับของกลุ่มใดไม่เพิ่ม

## 7 · failover (C4)

```bash
echo failover > ~/hw/PHASE
bash ~/hw/app/ai/serve/cluster.sh c3
for p in 8001 8002; do until curl -sf 127.0.0.1:$p/v1/models | grep -q '"trained"'; do sleep 5; done; done
```

เครื่องเรา (สคริปต์สั่ง loadgen บนเครื่องเช่าเองผ่าน ssh · `source ~/hw/env.sh` ให้):

```powershell
cd hw/app/e2e; node gpu-scenes.mjs failover --ssh root@<host> --ssh-port <port>
```

1. เว็บส่งงานต่อเนื่องให้คิวมี 40–70 รายการ → มีคำขอของเว็บค้างอยู่บน GPU 1 เสมอ
2. `loadgen.py --failover`: N_f จาก c3 · วินาทีที่ 30 `cluster.sh kill-gpu 1` (SIGKILL ทั้ง process group ทันที) · 90 วินาที
3. คำขอของเว็บที่ค้างบน 8002 ขาดก่อนได้ header → NGINX ส่งต่อ 8001 → `X-Upstream: 127.0.0.1:8002, 127.0.0.1:8001` → เว็บบันทึกแถวของ 8002 ที่ไม่มีคำตอบ → `/telemetry` ขึ้น `down` ทันที (กติกา "คำขอล่าสุดล้มเหลว" ของ README ไม่ต้องรอ 30 วินาที)
4. สคริปต์ตัด GIF วินาทีที่ 25–45 จาก t0 ของ loadgen · exit 1 ถ้า GPU 1 ไม่ขึ้น `down` ภายในวินาทีที่ 45 หรือตัวนับของ GPU 0 ไม่เพิ่ม · เวลาที่ขึ้น `down` อยู่ใน `<work>/gpu-failover.json`

บนเครื่องเช่าหลังจบ:

```bash
python3 ~/hw/app/ai/loadgen/summarize.py --print                    # summary.json รวม failover
grep -n "8002" ~/hw/results/serving/nginx_error.log | head -3       # connect() failed ภายใน 10 วินาทีหลังหยุด
```

ฉากไม่ผ่าน: อัดใหม่ได้ด้วย `bash ~/hw/app/ai/serve/cluster.sh c3` แล้วรันสคริปต์อีกครั้ง · README ให้ `hw_checker` ใช้**รอบแรก**: รอบแรกเป็นเจ้าของ `failover_timeline.json` และ `summary.json` เสมอ ส่วนรอบซ้ำเขียน `failover_timeline.rerun-<t0>.json` แยก ไม่ทับ (ใช้แค่อัด GIF ใหม่)

## 8 · teardown (ขั้นที่ 4 ข้อ 5 · ขั้นที่ 7)

```bash
cd ~/evidence/evidence/live/timelapse
ffmpeg -framerate 1 -i frames/train_%04d.jpg -vf scale=1280:-2 -c:v libx264 -crf 28 -preset slow -pix_fmt yuv420p train.mp4
ffmpeg -framerate 1 -i frames/eval_%04d.jpg  -vf scale=1280:-2 -c:v libx264 -crf 28 -preset slow -pix_fmt yuv420p eval.mp4
ls -la *.mp4                                                        # ≤ 10 MB (เกิน → -crf 32 หรือ scale=960)
echo teardown > ~/hw/PHASE
bash ~/hw/app/ai/serve/cluster.sh stop-gpu 0; bash ~/hw/app/ai/serve/cluster.sh stop-gpu 1; pkill nginx; pkill -f feed.py   # nginx -s stop ใช้ไม่ได้ (ไม่มี pid file)
nvidia-smi                                                          # ไม่มี process ค้างบน GPU
rm -f ~/hw/app/nginx/api_key.conf
find ~/hw/results -size +50M -name '*.log' -exec gzip {} \;           # ต้องมี -name '*.log' · ห้าม gzip adapter*.safetensors / adapter.tar.gz
vastai show instance <id> --raw > ~/evidence/evidence/live/vast_instance_end.json   # ลบค่าลับก่อน
kill $(cat ~/recorder.pid); tail -f ~/recorder.log                  # รอ "exit on signal ... final_push=ok"
```

เครื่องเรา ตามลำดับ:

1. `scp -r -P <port> root@<host>:~/hw/results/ hw/` (**ห้ามแก้ไฟล์ที่ได้มา**) · `results/train/weights/` ไม่ commit (เข้า Release)
2. ตรวจบน GitHub ว่า commit ล่าสุดของ `evidence-live` มี heartbeat ช่วง `teardown`
3. ลบเครื่อง → `vastai show instances` + เวลา UTC บรรทัดแรก → `instances_empty.txt`
4. ภายใน 60 นาที: `cd hw/app/dashboard; node backcheck.mjs --instance-id <id>` → `~/.shopsnap-capture/vast_backcheck.mp4` (Billing → Instances ว่าง · นาฬิกา UTC + nonce · ≤ 60 วินาที · ≤ 10 MB) · **ดูวิดีโอทั้งไฟล์**ก่อนคัดลอกไป `evidence/live/` ว่าอีเมล ยอดคงเหลือ และ API key เบลอทุกเฟรม · ถ้าหน้า Billing ไม่มีป้าย สคริปต์ exit 1 (ลองใหม่หรือเปิด `--headed` ดู)
5. หลังลบ 1–24 ชม.: export `vast_billing.csv` → push ลำดับ 3–5 ขึ้น `evidence-live` (commit ปิดงาน · ห้าม force push)
6. ลบ token `hw-evidence-11b` · เขียน [`results/cost.md`](../results/cost.md) จากแถวของ instance นี้
7. เติม [`COMPARE.md`](../results/train/COMPARE.md) · [`SERVING.md`](../results/serving/SERVING.md) · [`E2E.md`](../results/deploy/E2E.md) · [`DELIVERY.md`](../DELIVERY.md) แล้ว
   `git tag hw-final && git push origin main hw-final` · `gh release create hw-final hw/results/train/weights/adapter.tar.gz --title hw-final --notes "LoRA adapter"`

---

## ข้อเสี่ยงที่รู้ก่อนวันเช่า

| รหัส | เรื่อง | ผลกระทบ | ทางแก้ |
|---|---|---|---|
| R-1 ✅ | `/telemetry` ขึ้น `down` ช้าใน `gpu-failover.gif` | เดิม `stop-gpu` ส่ง SIGTERM แล้วรอ drain ≤ 10 วินาที และฆ่าแค่ process หลัก (`EngineCore` ค้างถือหน่วยความจำ GPU) → ขัดกับ README "หยุด process ทั้งหมดของกลุ่ม GPU 1 ที่วินาทีที่ 30 ±2" และ "หน่วยความจำ GPU 1 ลดลงภายใน 15 วินาที" · ถ้าเว็บไม่มีคำขอค้างบน GPU 1 ตอนหยุด หน้าเว็บต้องรอกติกาเงียบ 30 วินาที (ขึ้น `down` ราววินาทีที่ 60) | แก้แล้ว: `kill-gpu` ฆ่าทั้ง process group ทันที (loadgen ใช้เป็นค่าเริ่มต้น · unit test `ai/tests/test_cluster.py`) · `gpu-scenes.mjs failover` ให้เว็บมีคำขอค้างบน GPU 1 เสมอ → `down` ทันทีด้วยกติกา "คำขอล่าสุดล้มเหลว" · กติกา 30 วินาทีคงไว้ตาม README (ข้อกำหนด `upstream-row`) · ซ้อมกับระบบจำลอง: `down` ที่วินาทีที่ 32.3 |
| R-2 ✅ | สคริปต์อัดฉาก GPU และวิดีโอย้อนตรวจ | — | `e2e/gpu-scenes.mjs` (3 ฉาก · ตรวจเนื้อหาในภาพ · ตัดช่วงเวลา) · `dashboard/backcheck.mjs` (เบลอแบบไม่หลุดเฟรม · ยอดของ instance อ่านได้) · ซ้อมผ่านทั้งหมด |
| R-3 ✅ | repo ต้องมีบน GitHub ก่อนเปิด recorder | ขัดกับแผน push ครั้งเดียวตอนจบ | สร้างและ push แล้ว 2026-12-18 (`nghubly/cwn-id11-track-b` · `evidence-live`) |
| R-4 | vLLM ใช้ context เต็มของโมเดลถ้าไม่จำกัด | เปิดไม่ขึ้นบนการ์ด 24 GB | `cluster.sh` ตั้ง `--max-model-len 4096` แล้ว (ปรับด้วย `MAX_MODEL_LEN` · ส่ง flag เพิ่มด้วย `VLLM_EXTRA_ARGS`) |
| R-5 | `VLLM::EngineCore` ค้างหลังปิด vLLM | GPU ไม่ว่างตอนเปลี่ยนแบบ | `cluster.sh` หยุดทั้ง process group แล้ว (R-1) · ยังตรวจ `nvidia-smi` ระหว่างแบบ · `pkill -f EngineCore` ถ้ายังค้าง |
| R-6 | เวลา: ช่วง `eval` รวมเวลาเปิด vLLM 2 ตัว | เกิน 60 นาทีได้ถ้า val ช้า | `echo eval` เกิดเองทันทีที่ `train.py` จบ (ขั้นที่ 3) จึงต้องเปิด `cluster.sh c3` ต่อทันที และเริ่ม val ทันทีที่ทั้ง 2 พอร์ตพร้อม (ไม่เปิดก่อนในช่วง `train` เพราะจะยืดช่วง train ที่จำกัด 60 นาที) · งานในช่วงนี้: val 2,000 คำขอ + ชุดลับ 400 คำขอ ที่ 4 คำขอพร้อมกัน |
| R-7 ✅ | สลับ c1 → c2 → c3 แล้ว NGINX ยังใช้ conf เดิม | `nginx -s reload -c <ไฟล์ใหม่>` ให้ master อ่านไฟล์ที่ใช้ตอนเปิดซ้ำ · ผล c1/c2 จะวัดผ่าน conf ผิดแบบ | `cluster.sh` ปิด master เดิม (QUIT · รอจนออกจริง · zombie นับว่าตาย) แล้วเปิดด้วย conf ของแบบนั้น · ซ้อมกับ NGINX จริง c3 → c1 → c2 → c3 ได้ master ตามไฟล์ทุกครั้ง ≤ 1 วินาที |
| R-8 ✅ | ภาพ timelapse อยู่นอกช่วง (K15) · ช่วง `train` ยาวเกินเพราะสั่งขั้นต่อไปช้า (K5) | เดิมเริ่ม capture ก่อน `echo train` และ PHASE ค้างเป็น train จนพิมพ์ `echo eval` | `capture.mjs --phase` อ่าน PHASE จาก feed `/api/state` ทุกรอบ: รอก่อนเริ่ม · หยุดเองเมื่อเปลี่ยน · `train.py ...; echo eval` บรรทัดเดียว |
| R-9 ✅ | ภาพ timelapse รวมเกิน 30 MB | คุมแค่ 150 KB ต่อภาพ · ~330 ภาพ × 150 KB = 48 MB | ลด quality ทีละ 10 จนภาพละ ≤ 85 KB (≤ 28 MB) · เตือนเมื่อรวมเกิน 30 MB |
| R-10 ✅ | อัด failover ซ้ำแล้ว `failover_timeline.json` เป็นของรอบหลัง แต่ `hw_checker` ใช้รอบแรก | K11 · summary ไม่ตรงกัน | รอบแรกเป็นเจ้าของ `failover_timeline.json` เสมอ · รอบซ้ำเขียน `.rerun-<t0>.json` |
| R-11 ✅ | บทเรียนวันเช่า 2026-12-21 | setup ล้ม 3 จุด · tunnel หลุด · failover รอบแรกไม่ผ่าน | แก้ใน RUNBOOK แล้ว: `build-essential` · `brotli>=1.2` · `--batch-size 4 --grad-accum 4` (batch 8 OOM บน 24 GB) · tunnel วนต่อใหม่ · `make_fixtures.py` · `nohup ... < /dev/null` · NGINX GPU `max_fails=3 fail_timeout=10s` + `proxy_next_upstream_tries 2` (ทดสอบแบบจำลอง `ai/tests/test_nginx_failover.py`) |
