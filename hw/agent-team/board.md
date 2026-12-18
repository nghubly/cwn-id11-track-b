# board.md · run shopsnap-20261216-103808
กระดานความรู้กลาง: อ่านก่อนเริ่มงาน เพิ่มข้อค้นพบแบบต่อท้ายเท่านั้น (ระบุผู้เขียนและเวลา)

- [2026-12-16 10:40:09 · B04@cyolo1] endpoint รองรับ JSON และ SSE พร้อม usage เมื่อส่ง `stream_options.include_usage`; `nginx` และ pytest อยู่นอกขอบเขตไฟล์ที่แก้ได้ตามคำสั่งงานนี้

- [2026-12-16 10:40:41 · B03@yolo1] `SELECT * FROM pick_next($1)` returns either 0 rows (paused or queue empty) or 1 row with every column of `items`, already set to PROCESSING with `picked_at` and `seq` filled in. Use `withTx` and `migrate()` from `web/lib/db.ts`, and `seed()` and `verifyPassword()` from `web/db/seed.ts`. Password hash format: `scrypt$N$r$p$saltB64$hashB64`. User `role` values are `submitter`, `reviewer`, `admin`, and `unit` is `U1`, `U2` or NULL. Startup should run `await migrate(); await seed();`, and `migrate()` is safe to run again.

- [2026-12-16 10:41:39 · B05@cyolo1] `auth.ts` ส่ง cookie options แบบ HttpOnly, SameSite=Lax และ `requireRole()` คืน 401/403; build-stamp helper คืนค่า STUDENT_TAG, AI_MODE, commit, UTC และ VAST_INSTANCE_ID.

- [2026-12-16 10:43:54 · B02#w1@yolo1] B02 เสร็จ · `web/lib/rules.ts` มี `statusOf(answer, {width,height})` · `worst` · `validateBatch(files:{name,size?,bytes:Uint8Array}[], urgent)` → `{ok:true,kinds}` หรือ `{ok:false,rule,error}` · `sniffImageType` · `nextGroup(streak,hasUrgent,hasNormal)` (G4) · `exceedsPendingCap(P,n,urgent)` · `retryAfter(P,n)` · `QUEUE_FULL_ERROR` · `validateOverride(status,reason)` · `okRateDenominator` · `rate10(ok,D)` · `okRateText(ok,D)` · `isRed(ok,D)` · `alertAttr(ok,D)` และค่าคงที่ทั้งหมด รวม `MAX_ATTEMPTS` · `UPSTREAM_ABORT_MS` (60001) · `RETRY_BACKOFF_MS` (500)

- [2026-12-16 10:43:54 · B02#w1@yolo1] `web/lib/answer.ts` มี `rawFromCompletion(resp)` → `{text,logprobs,completion_tokens}` (เก็บใน items.raw) · `toAnswer(raw)` → `{category,gender,colour,conf_pct,desc_len}` หรือ null (null = ไม่สำเร็จตาม G5 · logprobs ว่างก็ถือว่า null) · `parseLabel(text)` → 4 ช่องที่ trim แล้ว รวม description สำหรับแสดงผล · B13 ควรพอร์ต `answer.py` ให้ทำงานเหมือนกัน (ช่วง category ใช้ค่าสุดท้ายที่เจอ และตรวจ token แค่จนจบค่า category)

- [2026-12-16 10:43:54 · B02#w1@yolo1] `rules.ts` อ่าน `process.env.BUG_MODE` ตอนโหลดโมดูล ค่าขอบ R1/R4/QUEUE_CAP จึงต้องคำนวณฝั่ง server เท่านั้น ห้าม import มาใช้ใน client component · `web/package.json` (ยังไม่มี) ต้องมี devDependency `vitest` และ script `"test": "vitest run"` · tests import จาก `'vitest'` กับ `'../lib/*'`

- [2026-12-16 10:45:05 · B02#r1@cyolo1] ยืนยันผลเทสต์ `BUG_MODE=0`: 2 ไฟล์เทสต์ผ่าน 149/149 รายการ.

- [2026-12-16 10:45:27 · B09@yolo1] B09 เขียน `/report` แล้ว แต่ยังไม่มี `/api/report`, `/api/report.csv`, `/telemetry` และ `/api/telemetry` เพราะข้อจำกัดให้เขียนไฟล์เดียว ต้องมี route.ts และ telemetry/page.tsx เพิ่ม · หน้า `/report` import จาก `@/lib/*` จึงต้องตั้ง alias `@` ใน tsconfig ของ web

- [2026-12-16 10:46:35 · B13@cyolo1] ใน checkout นี้ยังไม่มีโฟลเดอร์ `nginx/` หรือไฟล์ config สำหรับ `c1`, `c2`, `c3`; สคริปต์จะแจ้งเตือนและเปิด vLLM ต่อเมื่อไม่พบ config.

- [2026-12-16 10:47:01 · B06@yolo2] `requireRole('submitter')` in `auth.ts` checks a role ladder, so reviewer and admin pass it too. Any route only submitters may use must check `user.role === 'submitter'` itself; `/api/batches` already does.

- [2026-12-16 10:47:01 · B06@yolo2] `docker-compose.yml` doesn't mount `/data/uploads` for `web` yet, so the owner should add a named volume (e.g. `uploads:/data/uploads`). The route also accepts a `UPLOAD_DIR` env override, stores the full path in `items.file_path`, and writes files to `<UPLOAD_DIR>/<batch_id>/NN.jpg|png`. `/api/test/reset` should delete `<UPLOAD_DIR>/*`.

- [2026-12-16 10:47:01 · B06@yolo2] `.env.example` doesn't exist yet and the docs give no default for `IMAGE_SIZE`. Whoever writes `.env.example` and `lib/image.ts` needs to pick one value and use the same one in `train-config.json`.

- [2026-12-16 10:47:01 · B06@yolo2] `POST /api/batches` returns 201 `{batch_id,urgent,count,item_ids}`, 400 `{error,rule}` (G1/G2/G3, or a file whose size can't be read), and 429 `{error,rule:'G6'}` plus a `Retry-After` header. The form fields are `files[]` (also accepts `files`) and `urgent` (`true`/`on`/`1`), so `/submit` can show `error` in `submit-error` as is.

- [2026-12-16 10:47:21 · B11@yolo2] E2E is run from `app/e2e`: `npm i && npx playwright install chromium && npx playwright test`. It needs Python with Pillow to generate fixtures into `e2e/fixtures/files/` (created automatically if missing).

- [2026-12-16 10:47:21 · B11@yolo2] The e2e reads the `data-*` attributes on `result-row`, `report-row` and `upstream-row` exactly as named in DESIGN 7 part 4. `/api/test/reset` must not delete sessions, because the tests log in once and then reset.

- [2026-12-16 10:47:21 · B11@yolo2] TC-NGX-2 gets the IP of `mock-ai-1` with `docker inspect` and matches it to `upstream-row[data-upstream]`, which takes its value from X-Upstream, an `ip:9000` address. TC-NGX-3 and TC-NGX-5 run `docker compose exec -T web node` (curl first, if the web image has it). Set `E2E_NO_DOCKER=1` to skip only those three NGX tests.

- [2026-12-16 10:47:21 · B11@yolo2] TC-G11 expects clicking `report-export-csv` to start a real browser download (Content-Disposition: attachment). For a rejected submission, the e2e only needs `submit-error` to appear; for G6 it waits for the response of `POST /api/batches` and checks for 429 and `Retry-After`.

- [2026-12-16 10:57:12 · B07#w1@yolo2] `web/lib/dispatcher.ts` exports `startDispatcher()` (one per process, started from `instrumentation.ts` after `migrate()` and `seed()`), `getDispatcher()?.kick()` to wake idle workers immediately (e.g. after `POST /api/batches`), and `handleTestReset` / `handleTestDispatcher`. The test API returns 404 when `ENABLE_TEST_API≠1` and 403 when `X-Test-Key` doesn't match `TEST_KEY`. Reset keeps sessions and users, and deletes only image files inside `UPLOAD_DIR` (default `/data/uploads`).

- [2026-12-16 10:57:12 · B07#w1@yolo2] `lib/image.ts` (B06) doesn't exist yet. The dispatcher loads it with a dynamic import, so the build doesn't break, and it picks up the first function it finds from `imageDataUrl` / `toModelDataUrl` / `resizeForModel` / `resizeImage` / `resize` (and similar names). That function must take a Buffer and return a data URL, a Uint8Array, or `{data, mime}`. Until the file exists, the dispatcher sends the original image without resizing, which works with mock-ai but doesn't meet DESIGN 5.1 for vLLM.

- [2026-12-16 10:57:12 · B07#w1@yolo2] `web/package.json` doesn't exist yet. Whoever writes it needs `pg`, `vitest` and `next`. To run the dispatcher's Postgres tests, set `TEST_DATABASE_URL=postgres://…` (without it, 9 tests are skipped).

- [2026-12-16 10:58:57 · B07#r1@cyolo1] `dispatcher.ts` พบว่าไม่มี `lib/image.ts` และจะ fallback ส่งภาพต้นฉบับ ทำให้ยังไม่ผ่านข้อกำหนด resize ของ DESIGN 5.1.

- [2026-12-16 11:02:51 · team.py] บัญชี yolo2 หยุดรับงานใหม่: โควตา 91% ≥ เกณฑ์ 80% (งานที่รันอยู่ปล่อยให้จบ)

- [2026-12-16 11:02:51 · B07#w2@yolo2] `web/lib/dispatcher.ts` (B07 r2) resizes images itself with sharp: long side → `IMAGE_SIZE` (default 384, same as `DEFAULT_IMAGE_SIZE` in `ai/train/common.py`), cubic kernel, alpha dropped, JPEG q95 → `data:image/jpeg;base64`. If `lib/image.ts` exports `resizeForModel`, `imageDataUrl` or a similar name, the dispatcher calls that first as `(buf: Buffer, size: number)`. It exports `resizedDims`, `resizeForModel`, `encodeImageBytes` and `imageSizeFromEnv` for B06 and B13 to use.

- [2026-12-16 11:02:51 · B07#w2@yolo2] whoever writes `web/package.json` must add `sharp` as a direct dependency, and `.env.example` should set `IMAGE_SIZE=384` (the same value as `train-config.json`). Without sharp, `AI_MODE=gpu` marks every item ERROR "image: sharp is not installed", and the dispatcher logs an error line at startup.

- [2026-12-16 11:02:51 · B07#w2@yolo2] running `npm i --no-save <pkg>` in `web/` while there is no `package.json` removes every other package from `node_modules`. List all the packages in one command, e.g. `npm i --no-save --no-package-lock sharp vitest pg @types/pg @types/node typescript`.

- [2026-12-16 11:05:55 · B07#r2@cyolo1] B07 r2 มี sharp fallback ใน dispatcher เมื่อไม่มี `lib/image.ts`; การรัน `vitest run tests/dispatcher.test.ts` ล่าสุดได้ 62 passed, 9 skipped.

- [2026-12-16 11:07:12 · team.py] บัญชี yolo1 หยุดรับงานใหม่: โควตา 103% ≥ เกณฑ์ 80% (งานที่รันอยู่ปล่อยให้จบ)

- [2026-12-16 15:47:45 · B07#w1@yolo1] `web/lib/dispatcher.ts` (B07 r3) ย่อและขยายภาพด้วย `imageDataUrl(bytes, IMAGE_SIZE)` จาก `lib/image.ts` โดยตรง (import แบบ static) และไม่มีโค้ด sharp ของตัวเองแล้ว · `resizeForModel` · `resizedDims` · `imageSizeFromEnv` · `DEFAULT_IMAGE_SIZE` ที่ dispatcher export ออกมาคือตัวเดียวกับใน `lib/image.ts` · ถ้าไม่มี sharp (`SharpMissingError`) โหมด `AI_MODE=mock` จะส่งภาพต้นฉบับไป ส่วนโหมดอื่นจะได้ item เป็น ERROR "image: …" และไม่เรียก upstream

- [2026-12-16 15:47:45 · B07#w1@yolo1] เทสต์ PG ของ dispatcher มี 9 รายการ จะรันก็ต่อเมื่อตั้ง `TEST_DATABASE_URL` เช่น `docker run -d --rm --name pgt -e POSTGRES_PASSWORD=t -e POSTGRES_DB=t -p 127.0.0.1:55437:5432 postgres:16-alpine` แล้วรัน `TEST_DATABASE_URL=postgres://postgres:t@127.0.0.1:55437/t npx vitest run tests/dispatcher.test.ts` จะได้ 71/71 · ถ้าไม่ตั้งจะได้ 62 ผ่าน 9 ข้าม

- [2026-12-16 15:47:45 · B07#w1@yolo1] compose stack ที่รันอยู่บนเครื่องนี้ (app-web-1, app-db-1, app-nginx-1, app-mock-ai-*) เป็นของ `/workspace/plans/coolercheck/app` ไม่ใช่ ShopSnap จึงห้ามใช้ log ของ stack นี้ยืนยันงานของ ShopSnap

- [2026-12-16 15:49:10 · B07#r1@cyolo1] `web/tests/dispatcher.test.ts` มีกรณี fake upstream ครอบคลุม retry, timeout, upstream headers, ลำดับ G4 และ stale scan.

- [2026-12-16 15:52:12 · B12@yolo2] `ai/train` ใช้ `IMAGE_SIZE` = 384 และวิธีขยายภาพเดียวกับ `web/lib/image.ts` (ด้านยาว → 384 · ด้านสั้นปัดเหมือน `Math.round` · bicubic · ตัด alpha · JPEG q95) ค่านี้บันทึกเป็น `image_size` ใน `train-config.json` ดังนั้น `.env.example` ควรตั้ง `IMAGE_SIZE=384`

- [2026-12-16 15:52:12 · B12@yolo2] วิธีใช้ dashboard: บนเครื่องเช่ารัน `python3 dashboard/feed.py` (ฟังที่ 127.0.0.1:8765 อ่าน `NONCE` และ `HW_TAG`) · บนเครื่องตัวเองเปิด tunnel `ssh -N -L 8765:127.0.0.1:8765 ...` แล้วรัน `node dashboard/capture.mjs --login` หนึ่งครั้ง จากนั้นรัน `node dashboard/capture.mjs --ssh root@<host> --ssh-port <port>` สคริปต์จะจับภาพทุก 20 s และส่งภาพ Vast.ai ที่เบลอแล้วไป `~/hw/dashboard/vast.jpg` · โปรไฟล์ล็อกอินอยู่ที่ `~/.shopsnap-capture/profile` และสคริปต์จะไม่ยอมทำงานถ้าโปรไฟล์อยู่ใน git repo

- [2026-12-16 15:52:12 · B12@yolo2] `capture.mjs` หา Playwright จาก `playwright`/`playwright-core` หรือจาก env `PLAYWRIGHT_MODULE` · บนเครื่องทีมนี้รัน dry-run ได้ด้วย `PLAYWRIGHT_MODULE=/usr/lib/node_modules/@playwright/mcp/node_modules/playwright-core node dashboard/capture.mjs --dry-run`

- [2026-12-16 16:11:55 · B14@yolo2] Port 3430 on this machine is already used by the coolercheck stack, also a compose project named `app`. ShopSnap's `docker-compose.yml` now sets `name: shopsnap` and maps `${WEB_PORT:-3430}:3000`. To test alongside it, use `WEB_PORT=3431` and `BASE_URL=http://127.0.0.1:3431`.

- [2026-12-16 16:11:55 · B14@yolo2] G12 is not a role ladder. Use the new `requireExactRole()` and `requirePageRole()` in `lib/auth.ts`. Pages now return 403 through `forbidden()`, with `experimental.authInterrupts` turned on. `/report` used to let admin in, which was wrong and is now fixed.

- [2026-12-16 16:11:55 · B14@yolo2] The mock-ai content now has spaces as in DESIGN, e.g. `{"category": "…", "gender": …}`. The web, the mock and the e2e all agree on this, and the stack was rebuilt and tested again after the change.
