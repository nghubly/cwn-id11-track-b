# System Design · ShopSnap (ข้อ 4 · แทร็ก B)

**ป้ายเครื่อง:** `hw-11b-26wzgy` · **อ้างอิง:** [REQUIREMENTS.md](REQUIREMENTS.md) · [USER-STORIES.md](USER-STORIES.md) · [PROBLEM.md](PROBLEM.md)

ระบบมี 2 ฝั่งคุยกันด้วย HTTP โดยตรง ไม่มีโบรกเกอร์ข้อความ:
- **เครื่องเรา:** เว็บ · PostgreSQL · Dispatcher
- **เครื่องที่เช่า 1 โหนด × 2 GPU:** NGINX · vLLM + Qwen3-VL-2B-Instruct + LoRA

เครื่องที่เช่าเรียกกลับมาที่เครื่องเราไม่ได้ Dispatcher จึงเป็นฝ่ายเรียกเสมอ · ฝั่ง GPU ส่งกลับเฉพาะคำตอบของโมเดล (ข้อความ + logprobs) · `answer` และสถานะคิดที่เว็บด้วยโค้ดชุดเดียวทั้ง 2 โหมด

---

## 1. Architecture (Mermaid 1/4)

```mermaid
flowchart LR
    subgraph LOCAL["เครื่องเรา · docker compose"]
        BR["เบราว์เซอร์"] -->|"HTTP :3430"| WEB["web · Next.js<br/>หน้าเว็บ + API<br/>lib/rules.ts · lib/answer.ts"]
        WEB --> DB[("db · PostgreSQL<br/>users · batches · items<br/>attempts · overrides · dispatch_state")]
        DSP["Dispatcher<br/>worker ใน container web"] --> DB
        subgraph MOCK["โหมดจำลอง AI_MODE=mock"]
            NM["nginx :8080<br/>least_conn + failover"] --> M0["mock-ai-0 :9000"]
            NM --> M1["mock-ai-1 :9000"]
        end
    end
    subgraph RENT["เครื่องที่เช่า · 1 โหนด × 2 GPU · AI_MODE=gpu"]
        NG["NGINX :8080<br/>API key · least_conn · failover<br/>proxy_buffering off · log_format hw"]
        NG --> G0["GPU 0 · vLLM :8001<br/>base + LoRA trained"]
        NG --> G1["GPU 1 · vLLM :8002<br/>base + LoRA trained"]
    end
    DSP -->|"POST /v1/chat/completions<br/>Authorization: Bearer"| NG
    DSP -.->|"AI_MODE=mock"| NM
```

| ส่วน | อยู่ที่ | หน้าที่ |
|---|---|---|
| `web` (Next.js 15 · Node 22) | เครื่องเรา :3430 | หน้าเว็บทั้งหมด · API · ตรวจ G1–G3 · G6 · อ่านขนาดภาพ · แปลง `raw` → `answer` · คิดสถานะ R1–R4 + G7 · รายงาน · `/telemetry` · Dispatcher รันเป็น worker ใน process เดียวกัน |
| `db` (PostgreSQL 16) | เครื่องเรา | บัญชี · รายการ · ผล · ประวัติแก้ผล · Outbox |
| `nginx` + `mock-ai-0` + `mock-ai-1` | เครื่องเรา (โหมดจำลอง) | API contract เดียวกับ vLLM (รวมแบบ stream) · ล็อกที่ `hw/app/logs/nginx_access.log` |
| NGINX (รุ่น 1.18 ขึ้นไป) | เครื่องที่เช่า :8080 (พอร์ตเดียวที่เปิด) | ตรวจ API key · `least_conn` (มี `zone`) · `proxy_buffering off` · `proxy_next_upstream error timeout non_idempotent` · `max_fails=1 fail_timeout=30s` · header `X-Request-Id` · `X-Upstream` |
| vLLM | GPU 0 `8001` · GPU 1 `8002` | 1 replica ต่อ GPU · Continuous Batching (`--max-num-seqs 256` · `--gpu-memory-utilization 0.90`) · `--enable-lora --lora-modules trained=<adapter> --max-lora-rank <≥ lora_rank>` · model ชื่อ base = Baseline · `CUDA_VISIBLE_DEVICES` ตามกลุ่ม |

**เงื่อนไขของ LoRA ที่ serve ได้:**
- vLLM รองรับ LoRA บน language backbone ของโมเดล multimodal ส่วน vision tower ยังเป็นแบบทดลอง จึงเทรน LoRA เฉพาะ projection ของ LLM (`q_proj` · `k_proj` · `v_proj` · `o_proj` · `gate_proj` · `up_proj` · `down_proj` ของ `language_model`) ไม่แตะ vision encoder
- ซ้อมโหลด adapter จากการเทรน 1 step ด้วย vLLM ก่อนเริ่มช่วง `train` จริง
- ถ้าโหลดไม่ได้ ทางสำรองคือ merge adapter เป็นโมเดลเต็มที่พอร์ตเดิม (8001 / 8002)
  - วัด Baseline ด้วย base ก่อน แล้วเปิดใหม่ด้วยโมเดลที่ merge เพื่อวัดตัวที่เทรน
  - NGINX ไม่ต้องปิดระหว่างสลับ ล็อกจึงยังต่อเนื่อง
  - บันทึกการเปลี่ยนนี้ใน `SERVING.md` · asset ใน Release ยังเป็น `adapter.tar.gz`

---

## 2. ER Diagram (Mermaid 2/4)

```mermaid
erDiagram
    USERS ||--o{ BATCHES : submits
    BATCHES ||--|{ ITEMS : contains
    ITEMS ||--o{ ATTEMPTS : "sent as"
    ITEMS ||--o{ OVERRIDES : "corrected by"
    USERS ||--o{ OVERRIDES : makes

    USERS {
        int id PK
        string username UK
        string password_hash
        string role "submitter reviewer admin"
        string unit "U1 U2 or null"
    }
    BATCHES {
        uuid id PK
        int user_id FK
        timestamptz created_at
    }
    ITEMS {
        uuid id PK
        bigint recv_no UK "bigserial receive order"
        uuid batch_id FK
        string unit
        bool urgent
        string item_name "original file name"
        string file_path
        int file_bytes
        int width "from file header"
        int height "from file header"
        string status "QUEUED PROCESSING OK WARN ALERT INVALID ERROR"
        string original_status "status from rules"
        bigint seq "first pick order"
        int attempts "0 to 3"
        string category
        string gender
        string colour
        int conf_pct "0 to 100"
        int desc_len
        string description
        jsonb raw "text logprobs completion_tokens"
        string upstream "last X-Upstream"
        string request_id "last X-Request-Id"
        string error
        timestamptz created_at
        timestamptz picked_at
        timestamptz finished_at
    }
    ATTEMPTS {
        bigint id PK
        uuid item_id FK
        int attempt_no
        string upstream
        string request_id
        int http_status
        int latency_ms
        bool ok
        string error
        timestamptz started_at
    }
    OVERRIDES {
        bigint id PK
        uuid item_id FK
        int reviewer_id FK
        string old_status
        string new_status
        string reason
        timestamptz created_at
    }
    DISPATCH_STATE {
        int id PK "always 1"
        bool paused
        int urgent_streak
    }
```

ดัชนี:
- partial `items(urgent, recv_no) WHERE status IN ('QUEUED','PROCESSING')` สำหรับการหยิบและนับ P ของ G6
- `items(seq)` สำหรับ `MAX(seq)` · `items(unit, created_at)` สำหรับ `/results` และรายงาน · `attempts(upstream, started_at)` สำหรับ `/telemetry`

`width` · `height` อ่านตอนรับชุด (FR-02) จึงคิด R4 ได้แม้รูปนั้นจะไม่ถูกส่งไปโมเดลสำเร็จ

---

## 3. Sequence ของงาน 1 ชุด (Mermaid 3/4)

```mermaid
sequenceDiagram
    actor U as ร้านค้า
    participant W as web + PostgreSQL
    participant D as Dispatcher
    participant N as NGINX :8080
    participant G as vLLM บน GPU 0 / GPU 1
    U->>W: 1 POST /api/batches (files, urgent)
    W->>W: 2 ตรวจ G1 G2 G3 · อ่าน width height · lock dispatch_state · ตรวจ G6
    alt ผิดกติกา
        W-->>U: 400 หรือ 429 + Retry-After · ไม่บันทึกรายการใด
    else ผ่าน
        W->>W: INSERT items สถานะ QUEUED
        W-->>U: 201 รับแล้ว
    end
    loop จนคิวว่าง (DISPATCH_CONCURRENCY worker)
        D->>W: 3 lock dispatch_state · เลือกด่วนหรือปกติตาม G4 · SKIP LOCKED · ตั้ง seq · PROCESSING
        loop attempt 1..3 จนสำเร็จ (G5)
            D->>N: 4 POST /v1/chat/completions + Bearer + X-Attempt
            N->>G: least_conn
            G-->>N: text + logprobs + usage
            N-->>D: 5 200 + X-Request-Id + X-Upstream
            D->>W: บันทึก ATTEMPTS · แปลง JSON ไม่ได้ = ไม่สำเร็จ
        end
        D->>W: 6 raw → answer (conf_pct · desc_len) → R1–R4 + G7 → status และ original_status
    end
    U->>W: 7 GET /results
    W-->>U: result-row พร้อม data-*
```

---

## 4. State ของรายการ (Mermaid 4/4)

```mermaid
stateDiagram-v2
    [*] --> QUEUED : ชุดผ่าน G1 G2 G3 G6
    QUEUED --> PROCESSING : Dispatcher หยิบตาม G4 และตั้ง seq ครั้งแรก
    PROCESSING --> PROCESSING : ไม่สำเร็จ และ attempts น้อยกว่า 3
    PROCESSING --> OK : สำเร็จ แล้วคิด R1 ถึง R4 และ G7
    PROCESSING --> WARN : สำเร็จ
    PROCESSING --> ALERT : สำเร็จ
    PROCESSING --> INVALID : สำเร็จ
    PROCESSING --> ERROR : ไม่สำเร็จครบ 3 ครั้ง
    OK --> Overridden : ผู้ตรวจทานแก้ผล G8
    WARN --> Overridden : ผู้ตรวจทานแก้ผล G8
    ALERT --> Overridden : ผู้ตรวจทานแก้ผล G8
    INVALID --> Overridden : ผู้ตรวจทานแก้ผล G8
    ERROR --> Overridden : ผู้ตรวจทานแก้ผล G8
    Overridden --> Overridden : แก้ซ้ำได้ · original_status คงเดิม
    OK --> [*]
    WARN --> [*]
    ALERT --> [*]
    INVALID --> [*]
    ERROR --> [*]
    Overridden --> [*]
    note right of ERROR
        ผู้ส่งงานส่งรูปนั้นใหม่ได้
        เป็นรายการใหม่ใน Outbox
    end note
```

- `Overridden` คือรายการที่ `status` ถูกตั้งใหม่เป็น `OK` / `WARN` / `ALERT` / `INVALID` โดยผู้ตรวจทาน · `data-original-status` แสดงสถานะที่กติกาคิดได้เสมอ
- `PROCESSING` ที่ `picked_at` เก่ากว่า 200 วินาที (worker ตายหรือเว็บถูกปิดกลางคัน) ถูกตั้งกลับเป็น `QUEUED` โดยตัวสแกนที่รันตอนเว็บเริ่มและทุก 30 วินาที โดยคง `seq` และ `attempts`

---

## 5. API Contract · Dispatcher ↔ NGINX ↔ upstream

### 5.1 `POST /v1/chat/completions` (รูปแบบ OpenAI ของ vLLM)

| ส่วน | ค่า |
|---|---|
| URL | `{AI_BASE_URL}/v1/chat/completions` · โหมดจำลอง `http://nginx:8080` · โหมด GPU `http://<ip เครื่องเช่า>:<พอร์ตที่ map กับ 8080>` |
| Header ที่ต้องมี | `Authorization: Bearer <AI_API_KEY>` · `Content-Type: application/json` |
| Header เสริม | `X-Item-Name` (ชื่อไฟล์ URL-encoded · mock ใช้หาค่า · vLLM ไม่สนใจ) · `X-Attempt` (1–3 · mock ใช้กับ `fail2`) |
| Timeout ฝั่งผู้เรียก | ไม่สำเร็จเมื่อ **เกิน** 60 วินาที (จนได้คำตอบครบ) · ครบพอดี 60.000 วินาทียังรับ · ตั้ง abort ที่ 60,001 ms |

Body (ชุดเดียวกันทั้ง Dispatcher · สคริปต์วัดผล · loadgen · ต่างกันแค่ `model` และ `stream`):

```json
{
  "model": "trained",
  "messages": [
    {"role": "system", "content": "<system prompt จาก results/train/prompt.md + รายการค่าจาก labels.json>"},
    {"role": "user", "content": [
      {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64,<ภาพต้นฉบับ>"}},
      {"type": "text", "text": "Label this product."}
    ]}
  ],
  "temperature": 0,
  "max_tokens": 160,
  "logprobs": true,
  "top_logprobs": 1,
  "stream": false
}
```

- `model`: `trained` (LoRA adapter) หรือ `Qwen/Qwen3-VL-2B-Instruct` (Baseline · ใช้เฉพาะตอนวัดผล) · เว็บใช้ `trained` เสมอ
- ภาพถูกขยายด้านยาวเป็น `image_size` (คงสัดส่วน · bicubic · ค่าเดียวกับใน `train-config.json`) ที่ฝั่งผู้เรียกก่อนเข้ารหัส base64 ทุกที่: เว็บ (`lib/image.ts` · sharp) · `run_eval.py` · `loadgen.py` (Pillow) · ตอนเทรนใช้ขั้นเดียวกัน จึงไม่พึ่งค่าตั้งของ vLLM · unit test เทียบขนาดผลลัพธ์ของ 2 ภาษาบนภาพ 60 × 80 · 49 × 80
- loadgen ใช้ `stream: true` · `stream_options: {"include_usage": true}` ตามโจทย์กลาง · Dispatcher ใช้ `stream: false`

### 5.2 คำตอบ 200 และการแปลงเป็น `answer`

```json
{
  "id": "chatcmpl-…",
  "model": "trained",
  "choices": [{
    "index": 0,
    "message": {"role": "assistant",
                "content": "{\"category\": \"Apparel\", \"gender\": \"Men\", \"colour\": \"Navy Blue\", \"description\": \"Navy blue men's round neck cotton T-shirt.\"}"},
    "logprobs": {"content": [{"token": "{\"", "logprob": -0.0001, "top_logprobs": […]}, …]},
    "finish_reason": "stop"
  }],
  "usage": {"prompt_tokens": 412, "completion_tokens": 31, "total_tokens": 443}
}
```

ฟังก์ชันเดียว `toAnswer(raw)` ใน `web/lib/answer.ts` (พอร์ตเป็น Python ใน `ai/eval/answer.py` พร้อม unit test ที่เทียบผลกับฝั่ง TS บนชุดตัวอย่างเดียวกัน):

1. **`raw.text`** = `message.content` · **`raw.completion_tokens`** = `usage.completion_tokens`
2. **`raw.logprobs`** = token ที่ประกอบเป็นค่าของ `category`: ต่อ `token` ทั้งหมดเป็นข้อความ (ต้องเท่ากับ `raw.text`) · หาช่วงอักขระ `[vs, ve)` ของค่า `category` ระหว่างเครื่องหมายคำพูด · เก็บทุก token ที่ช่วง `[start, end)` ของมันซ้อนกับ `[vs, ve)` ตามลำดับ เป็น `{"token", "logprob"}`
3. `JSON.parse(raw.text)` ต้องได้ object ที่มี `category` · `gender` · `colour` · `description` เป็น string ทั้ง 4 ช่อง · ไม่ได้ → `answer = null` · ไม่สำเร็จตาม G5
4. **`answer`** = `{category, gender, colour}` (trim) · `conf_pct = min(100, ⌊exp(Σ raw.logprobs[i].logprob) × 100⌋)` · `desc_len` = จำนวน code point ของ `description.trim()` (ตัดที่ 2,000)

`answer` คิดจาก `raw` เท่านั้น ผู้ตรวจจึงคำนวณซ้ำได้ (K9 · M3b)

### 5.3 คำตอบที่ไม่สำเร็จ

| รหัส | เมื่อ | Dispatcher ทำอะไร |
|---|---|---|
| 401 | ไม่มีหรือผิด API key (NGINX) | ไม่สำเร็จ · ลองซ้ำตาม G5 |
| 413 | body เกิน 32 MB (`client_max_body_size 32m`) | ไม่สำเร็จ (ไม่ควรเกิดเพราะ G2 กันไว้) |
| 400 | vLLM อ่านภาพหรือ body ไม่ได้ | ไม่สำเร็จ |
| 500 · 502 · 503 · 504 | upstream ผิดพลาด / ไม่มี upstream เหลือ | ไม่สำเร็จ |
| เกิน 60 วินาที · เชื่อมต่อไม่ได้ · `content` แปลงเป็น JSON ตาม 5.2 ข้อ 3 ไม่ได้ | — | ไม่สำเร็จ |

### 5.4 NGINX

```nginx
log_format hw '$request_id|$msec|$upstream_addr|$upstream_response_time|$request_time|$status|$request_method|$uri|hw-11b-26wzgy';
upstream vlm {
    zone vlm 256k;                  # ให้ทุก worker นับ connection ร่วมกัน least_conn จึงกระจายถูก
    least_conn;
    server 127.0.0.1:8001 max_fails=1 fail_timeout=30s;   # GPU 0
    server 127.0.0.1:8002 max_fails=1 fail_timeout=30s;   # GPU 1
    keepalive 512;
}
# location /v1/: ตรวจ Authorization ด้วย map → 401 · proxy_buffering off · proxy_read_timeout 65s
#   proxy_next_upstream error timeout non_idempotent · proxy_http_version 1.1 · proxy_set_header Connection ""
# add_header X-Request-Id $request_id always; add_header X-Upstream $upstream_addr always;
# client_max_body_size 32m;
# access_log /root/hw/results/serving/nginx_access.log hw; error_log /root/hw/results/serving/nginx_error.log warn;
```

ไฟล์ config 4 ชุด:
- `nginx_c1.conf`: upstream พอร์ต `8001` อย่างเดียว · vLLM เปิดด้วย `--max-num-seqs 1`
- `nginx_c2.conf`: upstream พอร์ต `8001` อย่างเดียว · vLLM `--max-num-seqs 256` (Continuous Batching)
- `nginx.gpu.conf`: แบบที่ 3 ทั้ง 2 พอร์ต · คัดลอกเป็น `results/serving/nginx.conf` ตอนส่ง
- `nginx.mock.conf`: โหมดจำลอง upstream `mock-ai-0:9000` · `mock-ai-1:9000` รูปแบบล็อกเดียวกัน

ทุกไฟล์มี `include api_key.conf` (map ของ `Authorization` ที่มี key จริง แยกไฟล์และไม่ commit) · เปิด NGINX ตั้งแต่ช่วง `eval` แล้วสลับแบบด้วย `nginx -s reload` เพื่อให้ล็อกเป็นไฟล์เดียวต่อเนื่อง

---

## 6. Outbox และ Dispatcher (G3 · G4 · G5 · G6)

### 6.1 G3 · ชุดด่วน
`POST /api/batches` อ่าน `urgent` · ถ้า `urgent=true` และจำนวนรูป > `MAX_URGENT_BATCH` (5) → 400 + ข้อความใน `submit-error` · ตรวจก่อน G6 และก่อนบันทึก · ค่าเพดานอ่านจาก `lib/rules.ts` เท่านั้น

### 6.2 G6 · เพดาน 200 และ 429
ในธุรกรรมเดียวกับการ INSERT:
1. `SELECT … FROM dispatch_state WHERE id = 1 FOR UPDATE` (lock เดียวกับ Dispatcher กันการส่งพร้อมกันนับ P ซ้อน)
2. ถ้าชุดปกติ: `P = count(*) WHERE NOT urgent AND status IN ('QUEUED','PROCESSING')`
3. ถ้า `P + n > QUEUE_CAP` (200) → ROLLBACK · ตอบ 429 · `Retry-After = max(60, ceil((P + n − 200) / 8) × 60)` · ข้อความใน `submit-error`
4. ไม่เกิน → INSERT `batches` + `items` · COMMIT · ตอบ 201

ชุดด่วนข้ามข้อ 2–3

### 6.3 G4 · ลำดับ 4 : 1 และ `data-seq`
Worker แต่ละตัว (`DISPATCH_CONCURRENCY=8`) เรียก `SELECT * FROM pick_next(:max_streak)` (ฟังก์ชัน plpgsql · 1 round trip · `:max_streak` = `MAX_URGENT_STREAK` จาก `lib/rules.ts`):

```sql
SELECT paused, urgent_streak INTO st FROM dispatch_state WHERE id = 1 FOR UPDATE;
-- paused → คืนค่าว่าง (worker รอ 200 ms)
-- ถ้า st.urgent_streak < :max_streak → ลองหยิบด่วนก่อน:
SELECT id, urgent FROM items WHERE urgent AND status = 'QUEUED'
 ORDER BY recv_no LIMIT 1 FOR UPDATE SKIP LOCKED;
-- ถ้า streak ครบเพดาน หรือไม่มีด่วน → หยิบปกติแบบเดียวกัน (NOT urgent)
-- ถ้า streak ครบเพดานแต่ไม่มีปกติรอ → หยิบด่วนต่อได้
UPDATE items SET status = 'PROCESSING', picked_at = now(),
       seq = COALESCE(seq, (SELECT COALESCE(MAX(seq), 0) + 1 FROM items))   -- ตั้งเฉพาะการหยิบครั้งแรก
 WHERE id = picked.id;
UPDATE dispatch_state SET urgent_streak = CASE WHEN picked.urgent THEN urgent_streak + 1 ELSE 0 END
 WHERE id = 1;
```

- `recv_no` (bigserial) ให้ลำดับที่รับที่แน่นอน เพราะทุกแถวในชุดเดียวกันมี `created_at` เท่ากัน · INSERT แถวตามลำดับไฟล์ในชุด
- lock แถว `dispatch_state` ทำให้การหยิบเรียงกันทั้งระบบ `seq` จึงสะท้อนลำดับการหยิบจริง · การส่ง HTTP ทำนอกธุรกรรม worker หลายตัวจึงประมวลผลขนานกันได้
- `POST /api/test/reset` ลบ items ทำให้ `seq` เริ่มที่ 1 เอง และตั้ง `urgent_streak = 0` · `paused = false`

### 6.4 G5 · ลองซ้ำไม่เกิน 3 ครั้ง
ลองซ้ำภายใน worker เดิมทันที (รายการคง `PROCESSING` ไม่กลับเข้าคิว จึงไม่กระทบ `seq` และ G4):

```text
for attempt in 1..3:
    attempts = attempt (บันทึกลง items ก่อนส่ง)
    ส่ง POST /v1/chat/completions (ไม่สำเร็จเมื่อเกิน 60 s, X-Attempt = attempt)
    บันทึกแถว ATTEMPTS (upstream, request_id, http_status, latency_ms, ok)
    สำเร็จ = HTTP 200 และ toAnswer(raw) ไม่เป็น null → คิดสถานะ → จบ
    ไม่สำเร็จ → รอ 0.5 s × attempt แล้วลองต่อ
ครบ 3 ครั้ง → status = original_status = 'ERROR'
```

### 6.5 `data-state` ของ `upstream-row`
ทุกข้อมูลมาจากตาราง `attempts` (reset ลบตารางนี้ จึงนับ "ตั้งแต่ reset" เอง) · เมื่อ `X-Upstream` เป็น `a, b` (NGINX ลองตัวถัดไป) Dispatcher บันทึกแถวของ `a` เป็น `ok=false · http_status=NULL` และแถวของ `b` ตามคำตอบจริง

- รายการ upstream = `DISTINCT upstream` ใน `attempts`
- `data-count` = จำนวนแถวที่ `http_status IS NOT NULL`
- `data-state = down` เมื่อ (ก) แถวล่าสุดของ upstream นั้นมี `http_status IS NULL` หรือ (ข) ไม่มีคำตอบจาก upstream นั้นใน 30 วินาทีล่าสุดขณะที่ upstream อื่นมี · นอกนั้น `up`

### 6.6 สถานะจากกติกา (`lib/rules.ts`)

```ts
export function statusOf(a: Answer, img: {width: number; height: number}): Status {
  const s: Status[] = [];
  if (Math.min(img.width, img.height) < R4_MIN_SIDE) s.push('INVALID');                 // R4 (50)
  s.push(a.conf_pct >= R1_OK_MIN ? 'OK' : a.conf_pct >= R1_WARN_MIN ? 'WARN' : 'ALERT'); // R1 (80, 50)
  if (a.desc_len < R2_MIN_LEN || a.desc_len > R2_MAX_LEN) s.push('WARN');               // R2 (20, 200)
  if (a.category.trim().toLowerCase() === 'personal care') s.push('WARN');              // R3
  return worst(s);                                                                       // G7
}
```

---

## 7. ข้อกำหนดของเว็บเพื่อการตรวจ (5 ส่วน)

### ส่วนที่ 1 · การเปิดระบบ

```bash
cd hw/app
cp .env.example .env
docker compose up -d --build
```

- `GET http://127.0.0.1:3430/api/health` ตอบ 200 `{"status":"ok"}` ภายใน 600 วินาที โดยไม่ต้องแก้ไฟล์ใด (เว็บรัน migration และ seed บัญชีเองตอนเริ่ม)
- `.env.example`: `AI_MODE=mock` · `ENABLE_TEST_API=1` · `TEST_KEY=hw-test-key` · `BUG_MODE=0` · `MOCK_DELAY_MS=200` · `STUDENT_TAG=hw-11b-26wzgy` · `AI_BASE_URL=http://nginx:8080` · `AI_API_KEY=mock-key` · `AI_MODEL=trained` · `DISPATCH_CONCURRENCY=8`
- service ใน `docker-compose.yml`: `web` · `db` · `nginx` · `mock-ai-0` · `mock-ai-1`
- NGINX โหมดจำลอง: `least_conn` + failover + `log_format hw` · เขียนล็อกที่ `hw/app/logs/nginx_access.log` (bind mount)
- ชุด 30 รูปได้สถานะสุดท้ายครบภายใน 60 วินาที (`MOCK_DELAY_MS=200` · 8 worker → ราว 1 วินาที)

### ส่วนที่ 2 · บัญชีทดสอบ (รหัสผ่าน `Hw-test-pass` ใช้ได้เฉพาะโหมดจำลอง)

| ชื่อผู้ใช้ | บทบาท | หน่วยงาน |
|---|---|---|
| `staff1` | ผู้ส่งงาน (ร้านค้า A) | `U1` |
| `staff2` | ผู้ส่งงาน (ร้านค้า B) | `U2` |
| `reviewer1` | ผู้ตรวจทาน (เจ้าหน้าที่ตรวจรายการสินค้า) | ทุกร้าน |
| `admin1` | ผู้ดูแลระบบ (เจ้าหน้าที่ไอที) | — |

### ส่วนที่ 3 · ตัวประมวลผลจำลองและ API ทดสอบ

**การอ่านชื่อไฟล์**
- `mock-ai-0` · `mock-ai-1` ใช้ API contract ส่วน 5 (ทั้ง `stream: false` และ `stream: true` แบบ SSE พร้อม `usage`)
- อ่าน `X-Item-Name` ด้วย regex `^k([ACFP])_f(\d+)_d(\d+)` ไม่สนนามสกุลและข้อความต่อท้าย เช่น `kA_f90_d100_a.jpg`
- ชื่อแบบอื่น หรือ `f` > 100 หรือ `d` > 2,000 ให้ใช้ค่าตั้งต้น `kA_f90_d100`
- หมวด: `A` = `Apparel` · `C` = `Accessories` · `F` = `Footwear` · `P` = `Personal Care` · `gender` = `Unisex` · `colour` = `Black`

**คำตอบที่ mock สร้าง**
- `content` = `{"category": "<หมวด>", "gender": "Unisex", "colour": "Black", "description": "<D>"}`
- `D` = ข้อความ `ShopSnapMockItem` ต่อซ้ำแล้วตัดให้ยาว `d` code point พอดี (ไม่มีช่องว่าง จึงไม่ถูก trim)
- `logprobs.content` แบ่ง `content` เป็น 3 token: ส่วนก่อนค่าหมวด · ค่าหมวด · ส่วนที่เหลือ
- token ค่าหมวดมี `logprob = ln((f + 0.5) ÷ 100)` (ใช้ 0 เมื่อ `f` = 100) จึงได้ `conf_pct` = `f` พอดีทุกค่า 0–100 (ตรวจด้วยสคริปต์แล้ว) · token อื่นมี `logprob = 0`
- หน่วง `MOCK_DELAY_MS`

**ค่าพิเศษในชื่อไฟล์**
- `poison` → 500 ทุกครั้ง
- `fail2` → 500 เมื่อ `X-Attempt` ≤ 2 (ไม่ขึ้นกับว่าไป mock ตัวไหน)

**ขนาดภาพ:** R4 ใช้ขนาดจากไฟล์ที่อัปโหลดจริง ซึ่งเว็บอ่านเองตอนรับชุด ไม่ใช่ค่าจาก mock

API ทดสอบ (`ENABLE_TEST_API=1` และ header `X-Test-Key: hw-test-key` · ไม่มี key → 403):

| API | ผล |
|---|---|
| `POST /api/test/reset` | ลบ items · attempts · overrides · batches · ไฟล์ภาพ · คงบัญชี · `paused=false` · `urgent_streak=0` |
| `POST /api/test/dispatcher` `{"paused": true}` / `{"paused": false}` | หยุด / เปิด Dispatcher |

API ของเว็บทั้งหมด (ทุกเส้นทางตรวจ session และบทบาทตาม G12 · ไม่เข้าสู่ระบบ → 401 · บทบาทไม่ถึง → 403):

| เส้นทาง | บทบาท | หน้าที่ |
|---|---|---|
| `POST /api/auth/login` · `POST /api/auth/logout` · `GET /api/auth/me` | ทุกคน | เข้า/ออกจากระบบ · ข้อมูลผู้ใช้ปัจจุบัน |
| `POST /api/batches` | ผู้ส่งงาน | ส่งชุด (multipart `files[]` · `urgent`) · 201 / 400 / 429 + `Retry-After` |
| `GET /api/items` | ผู้ส่งงาน (ร้านตัวเอง) · ผู้ตรวจทาน (ทุกร้าน) | รายการทั้งหมดสำหรับ `/results` ใหม่อยู่บน |
| `POST /api/items/{id}/override` | ผู้ตรวจทาน | `{"status","reason"}` ตาม G8 · 400 เมื่อเหตุผลสั้นไป |
| `GET /api/report?date=YYYY-MM-DD` · `GET /api/report.csv?date=` | ผู้ตรวจทาน | ข้อมูล `report-row` · ไฟล์ CSV ตาม G11 |
| `GET /api/telemetry` | ผู้ดูแลระบบ | `pending` และรายการ upstream |
| `GET /api/health` | ไม่ต้องเข้าสู่ระบบ | `{"status":"ok"}` |

### ส่วนที่ 4 · หน้าเว็บ · `data-testid` · แอตทริบิวต์

| หน้า | เส้นทาง | `data-testid` |
|---|---|---|
| เข้าสู่ระบบ | `/login` | `login-username` · `login-password` · `login-submit` · `login-error` |
| ส่งงาน | `/submit` | `submit-files` (input type=file multiple accept=".jpg,.jpeg,.png") · `submit-urgent` (checkbox) · `submit-send` · `submit-error` |
| ผล | `/results` | `result-row` · ในแถวมี `override-open` (เฉพาะผู้ตรวจทาน) |
| แก้ผล | กล่องโต้ตอบ | `override-status` (select: OK WARN ALERT INVALID) · `override-reason` · `override-submit` · `override-error` |
| รายงานรายวัน | `/report` | `report-date` (input type=date) · `report-row` · `report-export-csv` |
| สถานะระบบ | `/telemetry` | `telemetry-pending` · `upstream-row` |
| ทุกหน้า | — | `build-stamp`: `STUDENT_TAG` · `AI_MODE` · commit แบบสั้น · เวลา UTC ของเซิร์ฟเวอร์ · `VAST_INSTANCE_ID` (โหมด GPU) |

| องค์ประกอบ | แอตทริบิวต์ |
|---|---|
| `result-row` | `data-item` (ชื่อไฟล์) · `data-unit` · `data-urgent` (`true`/`false`) · `data-status` · `data-original-status` · `data-seq` (ว่างเมื่อยังไม่ถูกหยิบ) · `data-attempts` (0–3) · `data-upstream` · `data-request-id` |
| `report-row` | `data-unit` · `data-ok-rate` (เช่น `90.0` หรือ `NA`) · `data-alert` (`red`/`none`) · `data-total` · `data-n-ok` · `data-n-warn` · `data-n-alert` · `data-n-invalid` · `data-n-error` |
| `upstream-row` | `data-upstream` (ค่าเดียวกับ `X-Upstream`) · `data-state` (`up`/`down`) · `data-count` |

- `/results` แสดงทุกรายการที่มีสิทธิ์ในหน้าเดียว ไม่แบ่งหน้า (≥ 300 แถว) ใหม่อยู่บน · รีเฟรชข้อมูลทุก 2 วินาที · `GET /api/items` ไม่ดึง `raw` · `file_path`
- `/report` เปิดมาเป็นวันนี้ตาม Asia/Bangkok · `total` = OK + WARN + ALERT + INVALID + ERROR
- คำขอที่ถูกปฏิเสธแสดงข้อความใน `submit-error` / `override-error` และไม่บันทึกรายการใดในชุด · G6 ตอบ 429 + `Retry-After` ที่ `POST /api/batches`
- ผู้ไม่มีสิทธิ์เข้าหน้าใด → กลับ `/login` (ยังไม่เข้าสู่ระบบ) หรือ 403 (เข้าสู่ระบบแล้วแต่บทบาทไม่ถึง)

### ส่วนที่ 5 · สิ่งที่ชุดทดสอบของผู้สอนตรวจ (V1–V17) และการรองรับ

| รหัส | การรองรับในระบบ |
|---|---|
| V1 | health · seed 4 บัญชี · `kA_f90_d100` / ชื่ออื่น (ภาพ 60 × 80) → `OK` |
| V2–V5 | R1–R4 ตามตารางค่าขอบใน REQUIREMENTS 2.2 คิดใน `lib/rules.ts` · R4 จากขนาดไฟล์จริง |
| V6 | G7 ด้วย `worst()` |
| V7 | G1 · G2 ตรวจจำนวนและ magic bytes + ขนาดก่อนบันทึก |
| V8 | G3 · `data-urgent` |
| V9 | G4 ตามส่วน 6.3 + API หยุด/เปิด Dispatcher |
| V10 | G5 ตามส่วน 6.4 + `fail2` / `poison` ของ mock |
| V11 | G6 ตามส่วน 6.2 |
| V12 | G8 · `override-open` เฉพาะผู้ตรวจทาน · `data-original-status` |
| V13 | G9 · G10 · G11 แบบจำนวนเต็ม (REQUIREMENTS G9) |
| V14 | G12 ทั้งหน้าและ API |
| V15 | `least_conn` ใน NGINX จำลอง · `/telemetry` นับ 2 upstream · ล็อก mount ออกมา |
| V16 | `proxy_next_upstream error timeout non_idempotent` + `max_fails=1` ใน NGINX จำลอง |
| V17 | `BUG_MODE=1` ตาม `BUGS-SECRET.md` |

---

## 8. โครงสร้างโค้ดเป้าหมายใต้ `hw/app/`

```text
hw/app/
├── docker-compose.yml       web · db · nginx · mock-ai-0 · mock-ai-1
├── .env.example
├── web/                     Next.js: app/ (หน้า + api/) · lib/rules.ts · lib/answer.ts · lib/image.ts (อ่านขนาด · ขยายเป็น image_size)
│                            lib/dispatcher.ts · lib/db.ts · lib/report.ts · lib/auth.ts · db/migrations/ · tests/ (unit)
├── nginx/                   nginx.mock.conf · nginx.gpu.conf (แบบที่ 3) · nginx_c1.conf · nginx_c2.conf
│                            api_key.conf.example (api_key.conf ที่มี key จริงไม่ commit)
├── mock-ai/                 server.py (FastAPI · OpenAI-compatible · stream + non-stream) · Dockerfile
├── dashboard/               index.html (4 ช่อง 1280×720) · feed.py (บนเครื่องเช่า ผ่าน tunnel) · capture.mjs (Playwright ทุก 20 วินาที + scp)
├── logs/                    nginx_access.log · nginx_error.log (โหมดจำลอง)
└── ai/
    ├── train/               prepare_data.py (แถว 1,000–9,999 · split.json · labels.json · DATA-CARD · K6)
    │                        prompt.py (สร้าง prompt.md) · train.py (LoRA · SEED · ≤ 60 นาที · train-log · val-log)
    ├── serve/               cluster.sh (vLLM 8001 / 8002 · c1 · c2 · c3 · stop-gpu · kill-gpu 1)
    ├── eval/                answer.py · metrics.py (acc_mean) · run_eval.py (--set hidden|val · --model baseline|trained ผ่าน NGINX ตาม ORDER)
    └── loadgen/             loadgen.py (stream · capacity · failover) · summarize.py (summary.json)
```
