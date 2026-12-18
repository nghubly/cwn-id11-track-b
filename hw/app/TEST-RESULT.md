# TEST-RESULT · ShopSnap (B14: รวมระบบและทดสอบ)

run: `shopsnap-20261216-103808` · วันที่ 2026-12-16 · เครื่อง: Linux (WSL2) 16 คอร์ · Docker Compose v5.7 · Node 22.23 · Python 3.12

> หมายเหตุสภาพแวดล้อม: บนเครื่องทดสอบนี้ พอร์ต **3430** ถูก stack ของโปรเจกต์อื่น (`/workspace/plans/coolercheck/app`, compose project ชื่อ `app`) ใช้อยู่แล้ว และ B14 ห้ามแตะงานนอก `app/` ของแผนนี้
> จึงทำ 2 อย่าง (ไม่เปลี่ยนค่าใน docs):
> 1. `docker-compose.yml` ตั้ง `name: shopsnap` เพื่อไม่ให้ชนกับ project อื่นที่อยู่ในโฟลเดอร์ชื่อ `app/` เหมือนกัน
> 2. พอร์ตฝั่ง host เป็น `${WEB_PORT:-3430}:3000` ค่าตั้งต้นยังเป็น 3430 ตาม DESIGN 7 · ในการทดสอบนี้ใช้ `WEB_PORT=3431` และ `BASE_URL=http://127.0.0.1:3431` สำหรับ Playwright

## 1. Unit test ของเว็บ (vitest)

| คำสั่ง | ผล |
|---|---|
| `cd web && npm install && npm test` | **3 ไฟล์ผ่าน · 211 ผ่าน · 9 ข้าม** (9 ข้อที่ข้ามคือเทสต์ PostgreSQL ของ Dispatcher ซึ่งต้องตั้ง `TEST_DATABASE_URL`) |
| `docker run -d --rm --name shopsnap-pgt -e POSTGRES_PASSWORD=t -e POSTGRES_DB=t -p 127.0.0.1:55438:5432 postgres:16-alpine` แล้ว `TEST_DATABASE_URL=postgres://postgres:t@127.0.0.1:55438/t npx vitest run` | **3 ไฟล์ผ่าน · 220/220 ผ่าน · ไม่ผ่าน 0** |

ไฟล์: `tests/rules.test.ts` · `tests/answer.test.ts` · `tests/dispatcher.test.ts`

## 2. เปิดระบบด้วย 3 คำสั่ง (NFR-04)

```bash
cd /workspace/plans/shopsnap/app
cp .env.example .env
WEB_PORT=3431 docker compose up -d --build      # บนเครื่องที่พอร์ต 3430 ว่าง ใช้ `docker compose up -d --build` ตรง ๆ
until curl -fsS http://127.0.0.1:3431/api/health; do sleep 1; done
```

| รายการ | ผล |
|---|---|
| `docker compose up -d --build` (build ครั้งแรก web + mock-ai ไม่มี cache ของ image เรา) | exit 0 ใน 66 s |
| `GET /api/health` → `200 {"status":"ok"}` | **73 s** นับจากเริ่ม `up` (เกณฑ์ ≤ 600 s) → **ผ่าน** |
| services | `shopsnap-web-1` (healthy) · `shopsnap-db-1` (healthy) · `shopsnap-nginx-1` · `shopsnap-mock-ai-0-1` · `shopsnap-mock-ai-1-1` |
| log ตอนเริ่ม | `[boot] migrations 001_init.sql · seeded 4 account(s)` · `[dispatcher] 8 workers · http://nginx:8080/v1/chat/completions · model=trained · max_streak=4` |
| smoke ด้วย curl | login `staff1` → 200 · `POST /api/batches` (`kP_f40_d100.jpg` + `kA_f90_d100_fail2.jpg`) → 201 · ผล `ALERT` attempts 1 และ `OK` attempts 3 · `logs/nginx_access.log` มีบรรทัด `…|hw-11b-26wzgy` ครบ 2 upstream · `/api/test/reset` ไม่มี key → 403 · มี key → 200 |

## 3. Playwright E2E (`BUG_MODE=0` · `AI_MODE=mock`)

```bash
cd /workspace/plans/shopsnap/app/e2e
npm i && npx playwright install chromium
BASE_URL=http://127.0.0.1:3431 npx playwright test --reporter=line
```

| ส่วน | จำนวน TC | ผล |
|---|---|---|
| Smoke · V1 (health · build-stamp · login-error · 4 บัญชี) | 1 | ผ่าน |
| ส่วน 2 · R1–R4 · G7 · MOCK (32 ไฟล์ + ตรวจ data-seq/upstream/request-id) | 33 | ผ่าน |
| G1 · G2 · G3 | 5 + 6 + 4 | ผ่าน (รวม TC-G1-4: 30 รูปได้สถานะสุดท้ายครบภายใน 60 s) |
| G4 · ลำดับ 4 : 1 | 3 | ผ่าน |
| G5 · ลองซ้ำ | 2 | ผ่าน |
| G6 · เพดาน 200 / 429 + Retry-After | 8 | ผ่าน |
| G8 · การแก้ผล | 5 | ผ่าน |
| G9 · G10 | 8 | ผ่าน |
| G11 · CSV | 1 | ผ่าน |
| G12 · สิทธิ์ | 5 | ผ่าน |
| ส่วน 5 · NGINX จำลอง + Failover (TC-NGX-1…5 ใช้ `docker compose` จริง ไม่ได้ตั้ง `E2E_NO_DOCKER`) | 5 | ผ่าน |
| **รวม** | **86** | **86 passed · 0 failed · 0 skipped · 4.1 นาที** |

## 4. pytest ของ mock-ai และ ai

venv นอก repo: `python3 -m venv /tmp/shopsnap-venv && /tmp/shopsnap-venv/bin/pip install fastapi 'uvicorn[standard]' httpx pytest pillow numpy` (ไม่ต้องใช้ torch/GPU)

| คำสั่ง | ผล |
|---|---|
| `cd mock-ai && /tmp/shopsnap-venv/bin/pytest -q` | **41 passed** · 0 failed · 0 skipped |
| `cd ai && /tmp/shopsnap-venv/bin/pytest -q` | **209 passed** · 0 failed · 0 skipped |

- mock-ai: regex ชื่อไฟล์ + ค่าตั้งต้น · description ยาว d code point · 3 token ต่อกันได้ content · `conf_pct == f` ทุกค่า 0–100 · `poison` · `fail2` · SSE + usage + `[DONE]`
- ai: `ai/eval/answer.py` (พอร์ตจาก `web/lib/answer.ts` · ใช้กรณีเดียวกับ `answer.test.ts`) · ขนาดภาพ 60×80 → 288×384 และ 49×80 → 235×384 ตรงกับ `resizedDims` ฝั่ง TS · metrics · loadgen/summarize (percentile nearest-rank · capacity · N_f) · import โมดูลใน `ai/train`
- แก้ระหว่างรวม: `mock-ai/server.py` สร้าง content แบบไม่มีช่องว่าง (`{"category":"…"`) ไม่ตรงกับ DESIGN 7 ส่วนที่ 3 จึงแก้เป็น `{"category": "…", "gender": …}` แล้ว rebuild และรัน e2e ใหม่ทั้งชุด (ส่วนที่ 5)

## 5. รันซ้ำทั้งชุดหลังแก้ทุกอย่างแล้ว (สถานะสุดท้าย)

| ขั้น | ผล |
|---|---|
| `docker compose down -v` → `cp .env.example .env` → `WEB_PORT=3431 docker compose up -d --build` | exit 0 · `/api/health` 200 ใน **9 s** (volume ใหม่ · ใช้ build cache) |
| `cd web && npm test` | 211 passed · 9 skipped (220/220 เมื่อตั้ง `TEST_DATABASE_URL`) |
| `cd e2e && BASE_URL=http://127.0.0.1:3431 npx playwright test` | **86 passed · 0 failed** (4.1 นาที) |
| `docker compose exec nginx nginx -t` | ผ่าน · ไฟล์ GPU `nginx/nginx_c1.conf` · `nginx_c2.conf` · `nginx.gpu.conf` ผ่าน `nginx -t` (ทดสอบใน container `nginx:alpine` พร้อม `api_key.conf` ตัวอย่าง) |

## 6. สิ่งที่ B14 เพิ่ม/แก้เพื่อให้ระบบรวมกันทำงาน

- **web:** `package.json` · `package-lock.json` · `tsconfig.json` (alias `@/*`) · `next.config.ts` (standalone · `authInterrupts` เพื่อให้หน้าเว็บตอบ 403 ด้วย `forbidden()`) · `vitest.config.ts` · `Dockerfile` (Node 22 · มี curl · healthcheck) · `.dockerignore`
- **หน้า:** `layout.tsx` + `components/BuildStamp.tsx` (build-stamp ทุกหน้า) · `components/Nav.tsx` · `/` (พาไปหน้าตามบทบาท) · `/login` · `/submit` · `/telemetry` · `forbidden.tsx` · `/results` แยกเป็น server guard + `ResultsClient.tsx` (เพิ่มขนาดภาพ เรียงจาก API) · `/report` ใช้ `lib/report.ts` และ guard เฉพาะ reviewer (เดิมให้ admin เข้าได้ ผิด G12)
- **API:** `auth/login` · `auth/logout` · `auth/me` · `items` · `items/[id]/override` · `report` · `report.csv` · `telemetry` · `health` · `lib/report.ts` · `lib/telemetry.ts`
- **lib/auth.ts:** เพิ่ม `requireExactRole()` · `requirePageRole()` · `homeFor()` (G12 ไม่ใช่ลำดับขั้น) · cookie `Secure` เปิดเมื่อ `COOKIE_SECURE=1` (stack จำลองเป็น http)
- **instrumentation.ts:** ข้าม boot ตอน `next build`
- **infra:** `nginx/nginx.mock.conf` · `nginx.gpu.conf` · `nginx_c1.conf` · `nginx_c2.conf` · `api_key.conf.example` · `mock-ai/Dockerfile` · `.env.example` · `.gitignore` · `logs/` · `docker-compose.yml` (`name: shopsnap` · `${WEB_PORT:-3430}` · volume `uploads` · `IMAGE_SIZE=384`)
- **ai:** `ai/eval/` (answer · metrics · run_eval) · `ai/loadgen/` (loadgen · summarize) · `ai/tests/` · `mock-ai/tests/` · `mock-ai/requirements.txt`

## 7. สรุปเกณฑ์เสร็จ

| เกณฑ์ | ผล |
|---|---|
| `cp .env.example .env && docker compose up -d --build` → `/api/health` 200 ภายใน 600 s | **ผ่าน**: build ครั้งแรก 73 s · มี cache 9 s (ทดสอบที่พอร์ต 3431 เพราะเครื่องนี้มี stack อื่นใช้ 3430 อยู่ · ค่าตั้งต้นยังเป็น 3430) |
| `npm test` (vitest) | **ผ่าน** 211 + 9 skipped / 220 ผ่านทั้งหมดเมื่อมี PG |
| pytest mock-ai · ai | **ผ่าน** 41/41 · 209/209 |
| Playwright e2e `BUG_MODE=0` | **ผ่าน** 86/86 |

ข้อที่ยังไม่ได้ทดสอบบนเครื่องนี้ (ต้องมี GPU): `ai/train` จริง · vLLM/`cluster.sh` · run_eval/loadgen กับโมเดลจริง (ทดสอบแค่กับ mock-ai) · `BUG_MODE=1` (ไม่อยู่ในเกณฑ์ของบล็อกนี้)
