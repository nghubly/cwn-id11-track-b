/**
 * ShopSnap · Playwright E2E (ข้อ 4 แทร็ก B) · ครอบคลุม TC ใน docs/TEST-DATA.md
 *   ส่วน 2 (R1–R4 · G7 · MOCK) · ส่วน 4 (G1–G12) · ส่วน 5 (NGX)
 *
 * รัน (จาก app/):
 *   cp .env.example .env && docker compose up -d --build
 *   cd e2e && npm i && npx playwright install chromium && npx playwright test
 *
 * - หน้าเว็บอ้างอิงด้วย data-testid เท่านั้น (+ แอตทริบิวต์ data-* ของแถวตาม DESIGN 7 ส่วนที่ 4)
 * - ทุก describe เรียก POST /api/test/reset ก่อน · G4 G6 ใช้ POST /api/test/dispatcher หยุด/เปิด Dispatcher
 * - รอสถานะสุดท้ายด้วย expect.poll (หน้า /results รีเฟรชเองทุก 2 วินาที)
 * - TC-G5-2 ถึง TC-G5-4 เป็น unit test ของ Dispatcher (vitest ใน web/tests) จึงไม่อยู่ในไฟล์นี้
 * - ส่วน NGX เรียก `docker compose` ในโฟลเดอร์ app/ (ตั้ง E2E_NO_DOCKER=1 เพื่อข้ามเฉพาะข้อที่ต้องใช้ docker)
 */
import { test as base, expect, type Browser, type BrowserContext, type Page, type Response, type TestInfo } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';

// ------------------------------------------------------------------ ค่าคงที่
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:3430';
const TEST_KEY = process.env.TEST_KEY ?? 'hw-test-key';
const PASSWORD = process.env.E2E_PASSWORD ?? 'Hw-test-pass';
const TAG = process.env.STUDENT_TAG ?? 'hw-11b-26wzgy';
const NO_DOCKER = process.env.E2E_NO_DOCKER === '1';
// สคริปต์นี้มี 2 สำเนา: hw/app/e2e/ และ hw/test/e2e/ (ส่งงาน D4) → หา app/ เอง
const APP_DIR =
  process.env.APP_DIR ??
  (fs.existsSync(path.resolve(__dirname, '..', 'docker-compose.yml')) ? path.resolve(__dirname, '..') : path.resolve(__dirname, '..', '..', 'app'));
// E2E_VIDEO_DIR = อัดวิดีโอทุก context ของ s.open() + การ์ดผลท้ายเทสต์ → แปลงเป็น GIF ด้วย test/tools/make_gifs.py
const VIDEO_DIR = process.env.E2E_VIDEO_DIR;
const VIEW = { width: 1280, height: 720 };
const PYTHON = process.env.PYTHON ?? 'python3';
const FIX_DIR = path.resolve(APP_DIR, 'e2e', 'fixtures', 'files');
const NGINX_LOG = path.join(APP_DIR, 'logs', 'nginx_access.log');
const FAKE_ID = '00000000-0000-4000-8000-000000000000';

const FINAL = ['OK', 'WARN', 'ALERT', 'INVALID', 'ERROR'] as const;
type Status = (typeof FINAL)[number];
type User = 'staff1' | 'staff2' | 'reviewer1' | 'admin1';
type FilePayload = { name: string; mimeType: string; buffer: Buffer };
type Row = {
  item: string; unit: string; urgent: string; status: string; originalStatus: string;
  seq: string; attempts: string; upstream: string; requestId: string;
};

// ------------------------------------------------------------------ fixtures (ไฟล์ภาพ)
function ensureFixtures(): void {
  if (fs.existsSync(path.join(FIX_DIR, 'manifest.json'))) return;
  execFileSync(PYTHON, [path.join(APP_DIR, 'e2e', 'fixtures', 'make_fixtures.py'), '--out', FIX_DIR], { stdio: 'inherit' });
}

const bufCache = new Map<string, Buffer>();
function mimeOf(name: string): string {
  const ext = name.split('.').pop()!.toLowerCase();
  return ext === 'png' ? 'image/png' : ext === 'gif' ? 'image/gif' : 'image/jpeg';
}
/** ไฟล์ fixture ชื่อ `name` (อัปโหลดด้วยชื่อ `as` ถ้าระบุ) */
function fx(name: string, as?: string): FilePayload {
  let b = bufCache.get(name);
  if (!b) {
    ensureFixtures();
    b = fs.readFileSync(path.join(FIX_DIR, name));
    bufCache.set(name, b);
  }
  return { name: as ?? name, mimeType: mimeOf(name), buffer: b };
}
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const g1Files = (n: number) => range(1, n).map(i => fx(`kA_f90_d100_${i}.jpg`));
const qFiles = (n: number) => range(1, n).map(i => fx(`kA_f90_d100_q${i}.jpg`));

/** ไฟล์ตามสถานะสำหรับ G9 · G10 (ชื่อไม่ซ้ำ · ค่าจาก mock เท่าเดิมเพราะ regex อ่านเฉพาะส่วนต้น) */
const STATUS_SRC: Record<Status, string> = {
  OK: 'kA_f90_d100.jpg',
  WARN: 'kA_f60_d100.jpg',
  ALERT: 'kA_f40_d100.jpg',
  INVALID: 'kA_f90_d100_w49.jpg', // 49 × 80
  ERROR: 'kA_f90_d100_poison.jpg',
};
function statusFiles(c: Partial<Record<Status, number>>): FilePayload[] {
  const out: FilePayload[] = [];
  for (const s of FINAL) {
    const src = STATUS_SRC[s];
    for (const i of range(1, c[s] ?? 0)) out.push(fx(src, src.replace('.jpg', `_s${s[0].toLowerCase()}${i}.jpg`)));
  }
  return out;
}

// ------------------------------------------------------------------ API ทดสอบ
async function testApi(p: string, body: unknown): Promise<void> {
  const r = await fetch(BASE + p, {
    method: 'POST',
    headers: { 'X-Test-Key': TEST_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`${p} → ${r.status} ${await r.text()}`);
}
const resetAll = () => testApi('/api/test/reset', {});
const setPaused = (paused: boolean) => testApi('/api/test/dispatcher', { paused });

// ------------------------------------------------------------------ ผู้ใช้และหน้าเว็บ
const testSlug = (info: TestInfo) =>
  (info.title.match(/TC-[A-Z]+[0-9]*-\d+[a-z]?/)?.[0] ?? info.title.replace(/[^\w]+/g, '_').slice(0, 40)) + '-' + info.testId.slice(-6);

class Sessions {
  private ctxs: BrowserContext[] = [];
  readonly pages: Page[] = [];
  /** videoDir = อัดวิดีโอ (เฉพาะ fixture `s` ของ test · ไม่ใช่ beforeAll) */
  constructor(private browser: Browser, private videoDir?: string) {}
  /** เปิด context ใหม่ (cookie แยก) และเข้าสู่ระบบถ้าระบุผู้ใช้ */
  async open(user?: User): Promise<Page> {
    const ctx = await this.browser.newContext({
      baseURL: BASE, timezoneId: 'Asia/Bangkok', acceptDownloads: true, viewport: VIEW,
      ...(this.videoDir ? { recordVideo: { dir: this.videoDir, size: VIEW } } : {}),
    });
    this.ctxs.push(ctx);
    const page = await ctx.newPage();
    this.pages.push(page);
    if (user) await login(page, user);
    return page;
  }
  async close(): Promise<void> {
    for (const c of this.ctxs) await c.close().catch(() => {});
    this.ctxs = [];
  }
}

/** หลังจบเทสต์: รวมวิดีโอทุกหน้า + การ์ดผล แล้วเขียน _manifest/<slug>.json ให้ make_gifs.py */
async function writeVideoManifest(browser: Browser, s: Sessions, info: TestInfo, dir: string): Promise<void> {
  const videos: string[] = [];
  for (const p of s.pages) {
    const v = await p.video()?.path().catch(() => undefined);
    if (v && fs.existsSync(v) && fs.statSync(v).size > 0) videos.push(v);
  }
  // การ์ดผลท้ายเทสต์ (ข้อที่ไม่มีหน้าเว็บ เช่น API หรือสคริปต์ล้วน จะมีแต่การ์ดนี้)
  const ctx = await browser.newContext({ viewport: VIEW, recordVideo: { dir, size: VIEW } });
  const card = await ctx.newPage();
  const color = info.status === 'passed' ? '#1a7f37' : info.status === 'skipped' ? '#9a6700' : '#cf222e';
  const esc = (t: string) => t.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
  await card.setContent(
    `<body style="margin:0;font:22px system-ui,'Noto Sans Thai',sans-serif;background:#0f1115;color:#e6e8ee;display:flex;flex-direction:column;justify-content:center;height:100vh;padding:0 60px">
     <div style="font-size:18px;color:#8b93a7">ShopSnap · Playwright · ${new Date().toISOString().slice(0, 19)}Z · ${TAG}</div>
     <h1 style="font-size:30px;margin:14px 0">${esc(info.title)}</h1>
     <div style="font-size:44px;font-weight:700;color:${color}">${(info.status ?? '').toUpperCase()}</div>
     <div style="margin-top:12px;color:#8b93a7">${[(info.duration / 1000).toFixed(1) + ' s', ...info.annotations.map(a => esc(a.description ?? a.type))].join(' · ')}</div>
     <pre style="white-space:pre-wrap;font-size:15px;color:#ff8080">${esc((info.error?.message ?? '').replace(/\x1b\[[0-9;]*m/g, '').slice(0, 600))}</pre></body>`,
  );
  await card.waitForTimeout(1500);
  const cardVideo = card.video();
  await ctx.close();
  if (cardVideo) videos.push(await cardVideo.path());
  fs.mkdirSync(path.join(VIDEO_DIR!, '_manifest'), { recursive: true });
  fs.writeFileSync(
    path.join(VIDEO_DIR!, '_manifest', `${testSlug(info)}.json`),
    JSON.stringify({ title: info.title, ids: info.title.match(/TC-[A-Z]+[0-9]*-\d+/g) ?? [], status: info.status, videos }),
  );
}

const test = base.extend<{ s: Sessions }>({
  // auto: ทุกเทสต์ได้การ์ดผล/วิดีโอ แม้ไม่ได้เปิดหน้าเว็บ (เช่น TC-NGX-3..5 ที่เรียก API ล้วน)
  s: [async ({ browser }, use, info) => {
    const dir = VIDEO_DIR ? path.join(VIDEO_DIR, testSlug(info)) : undefined;
    const s = new Sessions(browser, dir);
    await use(s);
    await s.close();
    if (dir) await writeVideoManifest(browser, s, info, dir);
  }, { auto: true }],
});

/** ใช้ใน beforeAll (fixture `s` เป็นระดับ test) */
async function withSessions<T>(browser: Browser, fn: (s: Sessions) => Promise<T>): Promise<T> {
  const s = new Sessions(browser);
  try { return await fn(s); } finally { await s.close(); }
}

async function login(page: Page, user: User): Promise<void> {
  await page.goto('/login');
  await page.getByTestId('login-username').fill(user);
  await page.getByTestId('login-password').fill(PASSWORD);
  await page.getByTestId('login-submit').click();
  await expect(page).not.toHaveURL(/\/login(\?|#|$)/, { timeout: 20_000 });
}

type SubmitResult = { status: number | null; retryAfter: string | null };
/**
 * ส่งชุดผ่านหน้า /submit · expect='accepted' รอ 201 · 'rejected' รอ submit-error
 * (needResponse=true รอคำตอบของ POST /api/batches ด้วย เช่น 429 ของ G6)
 */
async function submit(
  page: Page,
  files: FilePayload[],
  opts: { urgent?: boolean; expect: 'accepted' | 'rejected'; needResponse?: boolean },
): Promise<SubmitResult> {
  await page.goto('/submit');
  await page.getByTestId('submit-files').setInputFiles(files);
  await page.getByTestId('submit-urgent').setChecked(!!opts.urgent);
  const seen: Response[] = [];
  const onResp = (r: Response) => {
    if (r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/batches') seen.push(r);
  };
  page.on('response', onResp);
  try {
    await page.getByTestId('submit-send').click();
    if (opts.expect === 'accepted') {
      await expect.poll(() => seen.length, { timeout: 120_000, message: 'รอคำตอบ POST /api/batches' }).toBeGreaterThan(0);
      expect(seen[0].status(), `POST /api/batches ควรได้ 201 (${files.length} ไฟล์)`).toBe(201);
    } else {
      await expect(page.getByTestId('submit-error')).toBeVisible({ timeout: 60_000 });
      if (opts.needResponse) {
        await expect.poll(() => seen.length, { timeout: 30_000, message: 'รอคำตอบ POST /api/batches' }).toBeGreaterThan(0);
      }
    }
  } finally {
    page.off('response', onResp);
  }
  const r = seen[0];
  return { status: r ? r.status() : null, retryAfter: r ? await r.headerValue('retry-after') : null };
}

/** ส่งทีละชุดไม่เกิน 30 รูป (G1) */
async function submitMany(page: Page, files: FilePayload[], urgent = false): Promise<void> {
  for (let i = 0; i < files.length; i += 30) {
    await submit(page, files.slice(i, i + 30), { urgent, expect: 'accepted' });
  }
}

async function gotoResults(page: Page): Promise<void> {
  if (new URL(page.url(), BASE).pathname !== '/results') await page.goto('/results');
}
async function readRows(page: Page): Promise<Row[]> {
  return page.getByTestId('result-row').evaluateAll(els =>
    els.map(e => {
      const d = (e as HTMLElement).dataset;
      return {
        item: d.item ?? '', unit: d.unit ?? '', urgent: d.urgent ?? '', status: d.status ?? '',
        originalStatus: d.originalStatus ?? '', seq: d.seq ?? '', attempts: d.attempts ?? '',
        upstream: d.upstream ?? '', requestId: d.requestId ?? '',
      };
    }),
  );
}
/** รอจน /results แสดง n แถวและทุกแถวมีสถานะสุดท้าย */
async function waitFinal(page: Page, n: number, timeout = 90_000): Promise<Row[]> {
  await gotoResults(page);
  let rows: Row[] = [];
  await expect
    .poll(async () => {
      rows = await readRows(page);
      return `${rows.filter(r => (FINAL as readonly string[]).includes(r.status)).length}/${rows.length}`;
    }, { timeout, intervals: [500, 1_000, 2_000], message: `รอสถานะสุดท้ายครบ ${n} แถว` })
    .toBe(`${n}/${n}`);
  return rows;
}
/** รอจน /results แสดง n แถว (ไม่สนสถานะ) */
async function waitRowCount(page: Page, n: number, timeout = 30_000): Promise<Row[]> {
  await gotoResults(page);
  let rows: Row[] = [];
  await expect.poll(async () => (rows = await readRows(page)).length, { timeout, message: `รอ ${n} แถว` }).toBe(n);
  return rows;
}
/** หลังถูกปฏิเสธ: รอ 2 รอบรีเฟรชแล้วยืนยันว่าจำนวนแถวยังเท่าเดิม */
async function expectRowCountStays(page: Page, n: number): Promise<void> {
  await page.goto('/results');
  await page.waitForTimeout(4_500);
  expect((await readRows(page)).length, 'ต้องไม่มีแถวใหม่ถูกบันทึก').toBe(n);
}
function one(rows: Row[], item: string): Row {
  const m = rows.filter(r => r.item === item);
  expect(m, `แถว ${item}`).toHaveLength(1);
  return m[0];
}
const rowLoc = (page: Page, item: string) =>
  page.getByTestId('result-row').and(page.locator(`[data-item="${item}"]`));

async function doOverride(page: Page, item: string, status: Exclude<Status, 'ERROR'>, reason: string): Promise<void> {
  await page.goto('/results');
  const row = rowLoc(page, item);
  await expect(row).toHaveCount(1);
  await row.getByTestId('override-open').click();
  await page.getByTestId('override-status').selectOption(status);
  await page.getByTestId('override-reason').fill(reason);
  await page.getByTestId('override-submit').click();
}

/** id ของรายการจาก GET /api/items (รองรับ array หรือ {items:[...]}) */
async function itemIdOf(page: Page, item: string): Promise<string> {
  const r = await page.request.get('/api/items');
  if (!r.ok()) return FAKE_ID;
  const j: any = await r.json().catch(() => null);
  const arr: any[] = Array.isArray(j) ? j : (j?.items ?? j?.rows ?? j?.data ?? []);
  const it = arr.find(x => [x?.item_name, x?.itemName, x?.name, x?.item].includes(item));
  return it?.id ?? FAKE_ID;
}

/** G12: หน้าใดที่ไม่มีสิทธิ์ → 403 หรือกลับ /login */
async function expectPageDenied(page: Page, p: string): Promise<void> {
  const resp = await page.goto(p);
  if (resp && resp.status() === 403) return;
  await expect(page, `${p} ต้องได้ 403 หรือกลับ /login`).toHaveURL(/\/login/, { timeout: 10_000 });
}
function expectApiDenied(resp: { status(): number; url(): string }, what: string): void {
  const ok = resp.status() === 403 || /\/login/.test(resp.url());
  expect(ok, `${what} ได้ ${resp.status()} (${resp.url()}) · ต้องเป็น 403 หรือกลับ /login`).toBe(true);
}

function todayBangkok(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date());
}
/** สูตร G9 แบบจำนวนเต็ม rate10 = ⌊(2000·OK + D) ÷ (2·D)⌋ · D = OK + WARN + ALERT */
function okRate(c: Partial<Record<Status, number>>): string {
  const ok = c.OK ?? 0;
  const d = ok + (c.WARN ?? 0) + (c.ALERT ?? 0);
  if (d === 0) return 'NA';
  const r10 = Math.floor((2000 * ok + d) / (2 * d));
  return `${Math.floor(r10 / 10)}.${r10 % 10}`;
}
const retryAfterOf = (p: number, n: number) => Math.max(60, Math.ceil((p + n - 200) / 8) * 60);

// docker compose (เฉพาะส่วน NGX)
function compose(args: string[], timeout = 120_000): string {
  return execFileSync('docker', ['compose', ...args], { cwd: APP_DIR, encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'] });
}
function containerIp(service: string): string {
  const id = compose(['ps', '-q', service]).trim();
  expect(id, `container ของ ${service}`).not.toBe('');
  const ip = execFileSync('docker', ['inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}', id], { encoding: 'utf8' })
    .trim().split(/\s+/)[0];
  expect(ip, `IP ของ ${service}`).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
  return ip;
}
type LogLine = { id: string; upstreams: string[]; tag: string };
function readNginxLog(): LogLine[] {
  if (!fs.existsSync(NGINX_LOG)) return [];
  return fs.readFileSync(NGINX_LOG, 'utf8').split('\n').filter(l => l.includes('|')).map(l => {
    const f = l.split('|');
    return {
      id: f[0].trim(),
      upstreams: (f[2] ?? '').split(',').map(x => x.trim()).filter(x => x && x !== '-'),
      tag: f[f.length - 1].trim(),
    };
  });
}
async function readUpstreams(page: Page): Promise<{ upstream: string; state: string; count: number }[]> {
  return page.getByTestId('upstream-row').evaluateAll(els =>
    els.map(e => {
      const d = (e as HTMLElement).dataset;
      return { upstream: d.upstream ?? '', state: d.state ?? '', count: Number(d.count ?? 'NaN') };
    }),
  );
}

// ====================================================================================
test.describe('Smoke · V1', () => {
  test.beforeAll(async () => { ensureFixtures(); await resetAll(); });

  test('TC-AUTH-1 · TC-AUTH-2 · TC-AUTH-3 · health · build-stamp · login-error', async ({ s, request }) => {
    const h = await request.get('/api/health');
    expect(h.status()).toBe(200);
    expect(await h.json()).toMatchObject({ status: 'ok' });

    const page = await s.open();
    await page.goto('/login');
    await expect(page.getByTestId('build-stamp')).toContainText(TAG);
    await expect(page.getByTestId('build-stamp')).toContainText('mock');
    await page.getByTestId('login-username').fill('staff1');
    await page.getByTestId('login-password').fill('wrong-password');
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('login-error')).toBeVisible();
    await expect(page).toHaveURL(/\/login/);

    for (const u of ['staff1', 'staff2', 'reviewer1', 'admin1'] as const) {
      const p = await s.open(u);
      await expect(p.getByTestId('build-stamp')).toContainText(TAG);
    }
  });
});

// ====================================================================================
// ส่วน 2 · R1–R4 · G7 · MOCK (ส่งครั้งเดียวใน beforeAll แล้วตรวจทีละ TC)
const R_CASES: { id: string; file: string; expect: Status }[] = [
  { id: 'TC-R1-1', file: 'kA_f49_d100.jpg', expect: 'ALERT' },
  { id: 'TC-R1-2', file: 'kA_f50_d100.jpg', expect: 'WARN' },
  { id: 'TC-R1-3', file: 'kA_f51_d100.jpg', expect: 'WARN' },
  { id: 'TC-R1-4', file: 'kA_f79_d100.jpg', expect: 'WARN' },
  { id: 'TC-R1-5', file: 'kA_f80_d100.jpg', expect: 'OK' },
  { id: 'TC-R1-6', file: 'kA_f81_d100.jpg', expect: 'OK' },
  { id: 'TC-R2-1', file: 'kA_f90_d19.jpg', expect: 'WARN' },
  { id: 'TC-R2-2', file: 'kA_f90_d20.jpg', expect: 'OK' },
  { id: 'TC-R2-3', file: 'kA_f90_d21.jpg', expect: 'OK' },
  { id: 'TC-R2-4', file: 'kA_f90_d199.jpg', expect: 'OK' },
  { id: 'TC-R2-5', file: 'kA_f90_d200.jpg', expect: 'OK' },
  { id: 'TC-R2-6', file: 'kA_f90_d201.jpg', expect: 'WARN' },
  { id: 'TC-R3-1', file: 'kP_f90_d100.jpg', expect: 'WARN' },
  { id: 'TC-R3-2', file: 'kA_f90_d100.jpg', expect: 'OK' },
  { id: 'TC-R3-3', file: 'kC_f90_d100.jpg', expect: 'OK' },
  { id: 'TC-R3-4', file: 'kF_f90_d100.jpg', expect: 'OK' },
  { id: 'TC-R4-1', file: 'kA_f90_d100_w49.jpg', expect: 'INVALID' },
  { id: 'TC-R4-2', file: 'kA_f90_d100_w50.jpg', expect: 'OK' },
  { id: 'TC-R4-3', file: 'kA_f90_d100_w51.jpg', expect: 'OK' },
  { id: 'TC-PRI-1', file: 'kP_f40_d100.jpg', expect: 'ALERT' },
  { id: 'TC-PRI-2', file: 'kA_f40_d100_w49.jpg', expect: 'INVALID' },
  { id: 'TC-MOCK-1', file: 'shirt.jpg', expect: 'OK' },
  { id: 'TC-R4-4', file: 'kA_f90_d100_h49.jpg', expect: 'INVALID' },
  { id: 'TC-R1-7', file: 'kA_f0_d100.jpg', expect: 'ALERT' },
  { id: 'TC-R1-7', file: 'kA_f100_d100.jpg', expect: 'OK' },
  { id: 'TC-R2-7', file: 'kA_f90_d0.jpg', expect: 'WARN' },
  { id: 'TC-PRI-3', file: 'kP_f90_d19.jpg', expect: 'WARN' },
  { id: 'TC-PRI-4', file: 'kP_f60_d250.jpg', expect: 'WARN' },
  { id: 'TC-MOCK-2', file: 'kC_f85_d30_a.jpg', expect: 'OK' },
  { id: 'TC-MOCK-3', file: 'kA_f101_d100.jpg', expect: 'OK' },
  { id: 'TC-MOCK-3', file: 'kA_f90_d2001.jpg', expect: 'OK' },
  { id: 'TC-MOCK-4', file: 'kP_f90_d100.png', expect: 'WARN' },
];

/** ค่าที่ mock ต้องตอบตามชื่อไฟล์ (DESIGN 7 ส่วนที่ 3) + ขนาดภาพของ fixture (TEST-DATA ส่วน 2) */
function expectedValues(file: string): { category: string; conf: number; size: string } {
  const CAT: Record<string, string> = { A: 'Apparel', C: 'Accessories', F: 'Footwear', P: 'Personal Care' };
  const m = file.match(/^k([ACFP])_f(\d+)_d(\d+)/);
  const ok = m && +m[2] <= 100 && +m[3] <= 2000;
  const size = /_w49/.test(file) ? '49 × 80' : /_w50/.test(file) ? '50 × 80' : /_w51/.test(file) ? '51 × 80' : /_h49/.test(file) ? '80 × 49' : '60 × 80';
  return { category: CAT[ok ? m![1] : 'A'], conf: ok ? +m![2] : 90, size };
}

test.describe('ส่วน 2 · R1–R4 · G7 · MOCK', () => {
  let rows: Row[] = [];

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(240_000);
    ensureFixtures();
    await resetAll();
    rows = await withSessions(browser, async s => {
      const page = await s.open('staff1');
      const files = R_CASES.map(c => fx(c.file));
      await submit(page, files.slice(0, 16), { expect: 'accepted' });
      await submit(page, files.slice(16), { expect: 'accepted' });
      return waitFinal(page, R_CASES.length);
    });
  });

  for (const c of R_CASES) {
    test(`${c.id} · ${c.file} → ${c.expect}`, async ({ s }) => {
      // หลักฐานบนหน้าจอ: เปิด /results แล้วเลื่อนไปที่แถวนั้น (ค่าที่ตรวจมาจาก DOM ของแถว)
      const page = await s.open('staff1');
      await gotoResults(page);
      const loc = rowLoc(page, c.file);
      await loc.scrollIntoViewIfNeeded();
      await loc.evaluate(el => { (el as HTMLElement).style.outline = '3px solid #f0b400'; });
      await expect(loc).toHaveAttribute('data-status', c.expect);
      // PLAN-REVIEW R-04: ตรวจค่าที่แสดงด้วย ไม่ใช่แค่สถานะ (หมวด · conf_pct · ขนาดภาพที่อ่านจากไฟล์จริง)
      const v = expectedValues(c.file);
      await expect(loc).toContainText(`หมวดหมู่: ${v.category}`);
      await expect(loc).toContainText('เพศ: Unisex · สี: Black');
      await expect(loc).toContainText(`ความเชื่อมั่น: ${v.conf}%`);
      await expect(loc).toContainText(`ขนาดภาพ: ${v.size}`);
      await page.waitForTimeout(600);
      const r = one(rows, c.file);
      expect(r.status).toBe(c.expect);
      expect(r.originalStatus).toBe(c.expect);
      expect(r.attempts).toBe('1');
      expect(r.unit).toBe('U1');
      expect(r.urgent).toBe('false');
    });
  }

  test('แอตทริบิวต์ result-row ครบ (seq · upstream · request-id)', async () => {
    for (const r of rows) {
      expect(r.seq, r.item).toMatch(/^\d+$/);
      expect(r.upstream, r.item).not.toBe('');
      expect(r.requestId, r.item).not.toBe('');
    }
  });
});

// ====================================================================================
test.describe('G1 · ขนาดชุด', () => {
  test.beforeAll(async () => { ensureFixtures(); await resetAll(); });
  test.beforeEach(async () => { await resetAll(); });

  test('TC-G1-1 · 0 รูป → submit-error', async ({ s }) => {
    const page = await s.open('staff1');
    await submit(page, [], { expect: 'rejected' });
    await expectRowCountStays(page, 0);
  });

  for (const [id, n] of [['TC-G1-2', 1], ['TC-G1-3', 29]] as const) {
    test(`${id} · ${n} รูป → รับ`, async ({ s }) => {
      const page = await s.open('staff1');
      await submit(page, g1Files(n), { expect: 'accepted' });
      await waitFinal(page, n);
    });
  }

  test('TC-G1-4 · 30 รูป → รับ และได้สถานะสุดท้ายครบภายใน 60 วินาที', async ({ s }) => {
    const page = await s.open('staff1');
    await submit(page, g1Files(30), { expect: 'accepted' });
    const rows = await waitFinal(page, 30, 60_000);
    expect(rows.every(r => r.status === 'OK')).toBe(true);
  });

  test('TC-G1-5 · 31 รูป → ปฏิเสธทั้งชุด ไม่มีแถวใหม่', async ({ s }) => {
    const page = await s.open('staff1');
    await submit(page, g1Files(31), { expect: 'rejected' });
    await expectRowCountStays(page, 0);
  });
});

// ====================================================================================
test.describe('G2 · ชนิดและขนาดไฟล์', () => {
  test.beforeAll(async () => { ensureFixtures(); await resetAll(); });
  test.beforeEach(async () => { await resetAll(); });

  for (const [id, file] of [
    ['TC-G2-1', 'kA_f90_d100_m1.jpg'],   // 5,242,879 ไบต์
    ['TC-G2-2', 'kA_f90_d100_eq.jpg'],   // 5,242,880 ไบต์
    ['TC-G2-4', 'kA_f90_d100.png'],
  ] as const) {
    test(`${id} · ${file} → รับ`, async ({ s }) => {
      const page = await s.open('staff1');
      await submit(page, [fx(file)], { expect: 'accepted' });
      const rows = await waitFinal(page, 1);
      expect(one(rows, file).status).toBe('OK');
    });
  }

  test('TC-G2-3 · 5,242,881 ไบต์ + ไฟล์ดี 2 ไฟล์ → ปฏิเสธทั้งชุด', async ({ s }) => {
    expect(fx('kA_f90_d100_p1.jpg').buffer.length).toBe(5_242_881);
    const page = await s.open('staff1');
    await submit(page, [fx('kA_f90_d100_p1.jpg'), fx('kA_f90_d100_1.jpg'), fx('kA_f90_d100_2.jpg')], { expect: 'rejected' });
    await expectRowCountStays(page, 0);
  });

  for (const [id, file] of [['TC-G2-5', 'kA_f90_d100.gif'], ['TC-G2-6', 'fake.jpg']] as const) {
    test(`${id} · ${file} → ปฏิเสธ`, async ({ s }) => {
      const page = await s.open('staff1');
      await submit(page, [fx(file)], { expect: 'rejected' });
      await expectRowCountStays(page, 0);
    });
  }
});

// ====================================================================================
test.describe('G3 · ชุดด่วน', () => {
  test.beforeAll(async () => { ensureFixtures(); await resetAll(); });
  test.beforeEach(async () => { await resetAll(); });

  for (const [id, n, urgent] of [['TC-G3-1', 4, true], ['TC-G3-2', 5, true], ['TC-G3-4', 6, false]] as const) {
    test(`${id} · ${urgent ? 'ด่วน' : 'ไม่ติ๊ก'} ${n} รูป → รับ · data-urgent="${urgent}"`, async ({ s }) => {
      const page = await s.open('staff1');
      await submit(page, g1Files(n), { urgent, expect: 'accepted' });
      const rows = await waitRowCount(page, n);
      expect(rows.map(r => r.urgent)).toEqual(Array(n).fill(String(urgent)));
    });
  }

  test('TC-G3-3 · ด่วน 6 รูป → ปฏิเสธทั้งชุด', async ({ s }) => {
    const page = await s.open('staff1');
    await submit(page, g1Files(6), { urgent: true, expect: 'rejected' });
    await expectRowCountStays(page, 0);
  });
});

// ====================================================================================
test.describe('G4 · ลำดับ 4 : 1 (data-seq)', () => {
  test.beforeAll(async () => { ensureFixtures(); await resetAll(); });
  test.beforeEach(async () => { await resetAll(); });
  test.afterEach(async () => { await setPaused(false); });

  const bySeq = (rows: Row[]) => [...rows].sort((a, b) => Number(a.seq) - Number(b.seq));

  test('TC-G4-1 · ปกติ 10 + ด่วน 5 + ด่วน 5 → U U U U N U U U U N U U N…', async ({ s }) => {
    const staff1 = await s.open('staff1');
    const staff2 = await s.open('staff2');
    await setPaused(true);
    await submit(staff1, range(1, 10).map(i => fx(`kA_f90_d100_n${String(i).padStart(2, '0')}.jpg`)), { expect: 'accepted' });
    await submit(staff2, range(1, 5).map(i => fx(`kA_f90_d100_ua${i}.jpg`)), { urgent: true, expect: 'accepted' });
    await submit(staff1, range(1, 5).map(i => fx(`kA_f90_d100_ub${i}.jpg`)), { urgent: true, expect: 'accepted' });
    const rev = await s.open('reviewer1');
    const queued = await waitRowCount(rev, 20);
    expect(queued.every(r => r.seq === ''), 'ยังไม่ถูกหยิบ data-seq ต้องว่าง').toBe(true);
    await setPaused(false);

    const rows = bySeq(await waitFinal(rev, 20));
    expect(rows.map(r => Number(r.seq))).toEqual(range(1, 20));
    const pattern = rows.map(r => (r.urgent === 'true' ? 'U' : 'N')).join(' ');
    expect(pattern).toBe('U U U U N U U U U N U U N N N N N N N N');
    expect(Math.max(...pattern.split(' N').map(x => x.split('U').length - 1))).toBeLessThanOrEqual(4);
    const normals = rows.filter(r => r.urgent === 'false');
    const urgents = rows.filter(r => r.urgent === 'true');
    expect(urgents.every(u => Number(u.seq) < Number(normals[2].seq))).toBe(true);
    // ในกลุ่มเดียวกันเรียงตามเวลาที่รับ
    expect(urgents.map(r => r.item)).toEqual([
      ...range(1, 5).map(i => `kA_f90_d100_ua${i}.jpg`),
      ...range(1, 5).map(i => `kA_f90_d100_ub${i}.jpg`),
    ]);
    expect(normals.map(r => r.item)).toEqual(range(1, 10).map(i => `kA_f90_d100_n${String(i).padStart(2, '0')}.jpg`));
  });

  test('TC-G4-2 · ด่วน 5 + 5 อย่างเดียว → seq 1–10 ติดกัน', async ({ s }) => {
    const staff1 = await s.open('staff1');
    await setPaused(true);
    await submit(staff1, range(1, 5).map(i => fx(`kA_f90_d100_ua${i}.jpg`)), { urgent: true, expect: 'accepted' });
    await submit(staff1, range(1, 5).map(i => fx(`kA_f90_d100_ub${i}.jpg`)), { urgent: true, expect: 'accepted' });
    await setPaused(false);
    const rows = bySeq(await waitFinal(staff1, 10));
    expect(rows.map(r => Number(r.seq))).toEqual(range(1, 10));
    expect(rows.every(r => r.urgent === 'true')).toBe(true);
    expect(rows.map(r => r.item)).toEqual([
      ...range(1, 5).map(i => `kA_f90_d100_ua${i}.jpg`),
      ...range(1, 5).map(i => `kA_f90_d100_ub${i}.jpg`),
    ]);
  });

  test('TC-G4-3 · ปกติ 3 รูปในชุดเดียว → seq 1–3 ตามลำดับไฟล์', async ({ s }) => {
    const staff1 = await s.open('staff1');
    await setPaused(true);
    await submit(staff1, g1Files(3), { expect: 'accepted' });
    await setPaused(false);
    const rows = await waitFinal(staff1, 3);
    for (const i of [1, 2, 3]) expect(one(rows, `kA_f90_d100_${i}.jpg`).seq).toBe(String(i));
  });
});

// ====================================================================================
test.describe('G5 · ลองซ้ำ', () => {
  test.describe.configure({ mode: 'serial' });
  test.beforeAll(async () => { ensureFixtures(); await resetAll(); });

  test('TC-G5-1 · fail2 → OK(3) · poison → ERROR(3) · ปกติ → OK(1)', async ({ s }) => {
    const page = await s.open('staff1');
    await submit(page, [fx('kA_f90_d100_fail2.jpg'), fx('kA_f90_d100_poison.jpg'), fx('kA_f90_d100.jpg')], { expect: 'accepted' });
    const rows = await waitFinal(page, 3);
    expect(one(rows, 'kA_f90_d100_fail2.jpg')).toMatchObject({ status: 'OK', attempts: '3' });
    expect(one(rows, 'kA_f90_d100_poison.jpg')).toMatchObject({ status: 'ERROR', originalStatus: 'ERROR', attempts: '3' });
    expect(one(rows, 'kA_f90_d100.jpg')).toMatchObject({ status: 'OK', attempts: '1' });
  });

  test('TC-G5-5 · ส่งรูป poison เดิมใหม่ในชื่อ kA_f90_d100.jpg → รายการใหม่ OK · รายการเก่ายัง ERROR', async ({ s }) => {
    const page = await s.open('staff1');
    await submit(page, [fx('kA_f90_d100_poison.jpg', 'kA_f90_d100.jpg')], { expect: 'accepted' });
    const rows = await waitFinal(page, 4);
    // /results ใหม่อยู่บน → แถวแรกคือรายการที่เพิ่งส่ง
    expect(rows[0]).toMatchObject({ item: 'kA_f90_d100.jpg', status: 'OK', attempts: '1' });
    expect(rows.filter(r => r.item === 'kA_f90_d100.jpg').map(r => r.status)).toEqual(['OK', 'OK']);
    expect(one(rows, 'kA_f90_d100_poison.jpg').status).toBe('ERROR');
  });
});

// ====================================================================================
test.describe('G6 · เพดาน 200 และ 429', () => {
  test.describe.configure({ mode: 'serial' });
  test.beforeAll(async () => { ensureFixtures(); await resetAll(); });
  test.afterAll(async () => { await setPaused(false); await resetAll(); });

  /** reset → หยุด Dispatcher → เติมคิวปกติให้ P = p (ชุดละไม่เกิน 30 · ไฟล์ kA_f90_d100_q<i>) */
  async function prepareQueue(page: Page, p: number): Promise<void> {
    await resetAll();
    await setPaused(true);
    for (let left = p; left > 0; left -= 30) {
      await submit(page, qFiles(Math.min(30, left)), { expect: 'accepted' });
    }
    await waitRowCount(page, p);
  }
  async function expect429(page: Page, n: number, p: number, urgent = false): Promise<void> {
    const ra = retryAfterOf(p, n);
    const r = await submit(page, qFiles(n), { urgent, expect: 'rejected', needResponse: true });
    expect(r.status).toBe(429);
    expect(r.retryAfter).toBe(String(ra));
  }

  test('TC-G6-1 · P=170 + ปกติ 29 (199) → 201', async ({ s }) => {
    test.setTimeout(300_000);
    const page = await s.open('staff1');
    await prepareQueue(page, 170);
    const r = await submit(page, qFiles(29), { expect: 'accepted' });
    expect(r.status).toBe(201);
    await waitRowCount(page, 199);
  });

  test('TC-G6-2 · P=170 + ปกติ 30 (200) → 201', async ({ s }) => {
    test.setTimeout(300_000);
    const page = await s.open('staff1');
    await prepareQueue(page, 170);
    const r = await submit(page, qFiles(30), { expect: 'accepted' });
    expect(r.status).toBe(201);
    const rows = await waitRowCount(page, 200);
    expect(rows.every(row => row.seq === '' && row.urgent === 'false'), 'Dispatcher หยุดอยู่ ทุกแถวยังไม่ถูกหยิบ').toBe(true);
  });

  // ต่อจาก TC-G6-2 (P = 200)
  test('TC-G6-3 · P=200 + ปกติ 1 → 429 · Retry-After 60 · ไม่บันทึก', async ({ s }) => {
    const page = await s.open('staff1');
    expect(retryAfterOf(200, 1)).toBe(60);
    await expect429(page, 1, 200);
    await expectRowCountStays(page, 200);
  });

  test('TC-G6-4 · P=200 + ปกติ 8 → 429 · Retry-After 60', async ({ s }) => {
    const page = await s.open('staff1');
    expect(retryAfterOf(200, 8)).toBe(60);
    await expect429(page, 8, 200);
    await expectRowCountStays(page, 200);
  });

  test('TC-G6-5 · P=200 + ปกติ 9 → 429 · Retry-After 120', async ({ s }) => {
    const page = await s.open('staff1');
    expect(retryAfterOf(200, 9)).toBe(120);
    await expect429(page, 9, 200);
    await expectRowCountStays(page, 200);
  });

  test('TC-G6-7 · P=200 + ด่วน 5 → 201', async ({ s }) => {
    const page = await s.open('staff1');
    const r = await submit(page, range(1, 5).map(i => fx(`kA_f90_d100_ua${i}.jpg`)), { urgent: true, expect: 'accepted' });
    expect(r.status).toBe(201);
    const rows = await waitRowCount(page, 205);
    expect(rows.filter(row => row.urgent === 'true')).toHaveLength(5);
  });

  test('TC-G6-8 · P=200 + ด่วนค้าง 5 + ปกติ 1 → 429 · Retry-After 60 (ด่วนไม่นับ)', async ({ s }) => {
    const page = await s.open('staff1');
    await expect429(page, 1, 200);
    await expectRowCountStays(page, 205);
  });

  test('TC-G6-6 · P=190 + ปกติ 27 (217) → 429 · Retry-After 180', async ({ s }) => {
    test.setTimeout(300_000);
    const page = await s.open('staff1');
    expect(retryAfterOf(190, 27)).toBe(180);
    await prepareQueue(page, 190);
    await expect429(page, 27, 190);
    await expectRowCountStays(page, 190);
  });
});

// ====================================================================================
test.describe('G8 · การแก้ผล', () => {
  const ITEM = 'kA_f90_d100.jpg';
  test.beforeAll(async () => { ensureFixtures(); await resetAll(); });
  test.beforeEach(async ({ browser }) => {
    await resetAll();
    await withSessions(browser, async s => {
      const page = await s.open('staff1');
      await submit(page, [fx(ITEM)], { expect: 'accepted' });
      const rows = await waitFinal(page, 1);
      expect(one(rows, ITEM).status).toBe('OK');
    });
  });

  for (const [id, reason, cps] of [
    ['TC-G8-1', 'หมวดผิด12', 9],
    ['TC-G8-4', '   abcdefghi   ', 9],
  ] as const) {
    test(`${id} · เหตุผล ${cps} code point หลัง trim → override-error`, async ({ s }) => {
      expect([...reason.trim()].length).toBe(cps);
      const page = await s.open('reviewer1');
      await doOverride(page, ITEM, 'WARN', reason);
      await expect(page.getByTestId('override-error')).toBeVisible();
      await expectRowCountStays(page, 1);
      await expect(rowLoc(page, ITEM)).toHaveAttribute('data-status', 'OK');
      await expect(rowLoc(page, ITEM)).toHaveAttribute('data-original-status', 'OK');
    });
  }

  for (const [id, reason, cps] of [
    ['TC-G8-2', 'หมวดผิด123', 10],
    ['TC-G8-3', 'หมวดผิด1234', 11],
  ] as const) {
    test(`${id} · เหตุผล ${cps} code point → รับ · WARN (original OK)`, async ({ s }) => {
      expect([...'หมวดผิด'].length).toBe(7);
      expect([...reason.trim()].length).toBe(cps);
      const page = await s.open('reviewer1');
      await doOverride(page, ITEM, 'WARN', reason);
      await gotoResults(page);
      await expect(rowLoc(page, ITEM)).toHaveAttribute('data-status', 'WARN', { timeout: 15_000 });
      await expect(rowLoc(page, ITEM)).toHaveAttribute('data-original-status', 'OK');
      await expect(page.getByTestId('override-error')).toHaveCount(0);
    });
  }

  test('TC-G8-5 · staff1 / admin1 ไม่เห็น override-open · POST override → 403', async ({ s }) => {
    const staff = await s.open('staff1');
    await waitRowCount(staff, 1);
    await expect(staff.getByTestId('override-open')).toHaveCount(0);
    const id = await itemIdOf(staff, ITEM);
    const body = { data: { status: 'WARN', reason: 'หมวดผิด1234' } };
    expect((await staff.request.post(`/api/items/${id}/override`, body)).status()).toBe(403);

    const admin = await s.open('admin1');
    await admin.goto('/results');
    await admin.waitForTimeout(2_500);
    await expect(admin.getByTestId('override-open')).toHaveCount(0);
    expect((await admin.request.post(`/api/items/${id}/override`, body)).status()).toBe(403);

    const rev = await s.open('reviewer1');
    await gotoResults(rev);
    await expect(rowLoc(rev, ITEM)).toHaveAttribute('data-status', 'OK');
  });
});

// ====================================================================================
test.describe('G9 · G10 · อัตราปกติและสีแดง', () => {
  const CASES: { id: string; c: Partial<Record<Status, number>>; rate: string; alert: 'red' | 'none' }[] = [
    { id: 'TC-G9-1', c: { INVALID: 2, ERROR: 1 }, rate: 'NA', alert: 'none' },
    { id: 'TC-G9-2', c: { OK: 7, WARN: 2, ALERT: 1, INVALID: 2, ERROR: 1 }, rate: '70.0', alert: 'red' },
    { id: 'TC-G9-3', c: { OK: 2, WARN: 1 }, rate: '66.7', alert: 'red' },
    { id: 'TC-G9-4', c: { OK: 1, WARN: 15 }, rate: '6.3', alert: 'red' },
    { id: 'TC-G10-1', c: { OK: 125, WARN: 42 }, rate: '74.9', alert: 'red' },
    { id: 'TC-G10-2', c: { OK: 3, WARN: 1 }, rate: '75.0', alert: 'none' },
    { id: 'TC-G10-3', c: { OK: 127, WARN: 42 }, rate: '75.1', alert: 'none' },
  ];

  test.beforeAll(async () => { ensureFixtures(); await resetAll(); });
  test.beforeEach(async () => { await resetAll(); });

  async function expectReport(page: Page, unit: string, c: Partial<Record<Status, number>>, rate: string, alert: string) {
    await page.goto('/report');
    await expect(page.getByTestId('report-date')).toHaveValue(todayBangkok());
    const row = page.getByTestId('report-row').and(page.locator(`[data-unit="${unit}"]`));
    await expect(row).toHaveCount(1);
    const total = FINAL.reduce((a, s) => a + (c[s] ?? 0), 0);
    await expect(row).toHaveAttribute('data-ok-rate', rate);
    await expect(row).toHaveAttribute('data-alert', alert);
    await expect(row).toHaveAttribute('data-total', String(total));
    await expect(row).toHaveAttribute('data-n-ok', String(c.OK ?? 0));
    await expect(row).toHaveAttribute('data-n-warn', String(c.WARN ?? 0));
    await expect(row).toHaveAttribute('data-n-alert', String(c.ALERT ?? 0));
    await expect(row).toHaveAttribute('data-n-invalid', String(c.INVALID ?? 0));
    await expect(row).toHaveAttribute('data-n-error', String(c.ERROR ?? 0));
  }
  async function submitStatuses(s: Sessions, c: Partial<Record<Status, number>>): Promise<void> {
    const staff = await s.open('staff1');
    const files = statusFiles(c);
    await submitMany(staff, files);
    const rows = await waitFinal(staff, files.length, 180_000);
    for (const st of FINAL) expect(rows.filter(r => r.status === st).length, st).toBe(c[st] ?? 0);
  }

  for (const k of CASES) {
    test(`${k.id} · ${JSON.stringify(k.c)} → ok-rate ${k.rate} · ${k.alert}`, async ({ s }) => {
      test.setTimeout(300_000);
      expect(okRate(k.c), 'ค่าคาดตรงกับสูตรจำนวนเต็ม').toBe(k.rate);
      await submitStatuses(s, k.c);
      await expectReport(await s.open('reviewer1'), 'U1', k.c, k.rate, k.alert);
    });
  }

  test('TC-G9-5 · TC-G10-2 แล้ว reviewer1 แก้ OK 1 รายการเป็น WARN → 50.0 · red', async ({ s }) => {
    const c = { OK: 3, WARN: 1 };
    await submitStatuses(s, c);
    const rev = await s.open('reviewer1');
    await expectReport(rev, 'U1', c, '75.0', 'none');
    const item = 'kA_f90_d100_so1.jpg';
    await doOverride(rev, item, 'WARN', 'หมวดผิด1234');
    await gotoResults(rev);
    await expect(rowLoc(rev, item)).toHaveAttribute('data-status', 'WARN', { timeout: 15_000 });
    expect(okRate({ OK: 2, WARN: 2 })).toBe('50.0');
    await expectReport(rev, 'U1', { OK: 2, WARN: 2 }, '50.0', 'red');
  });
});

// ====================================================================================
test.describe('G11 · CSV', () => {
  test.beforeAll(async () => { ensureFixtures(); await resetAll(); });

  test('TC-G11-1 · หลัง TC-G9-2 ใน U1 (U2 ไม่มีรายการ) → CSV ตรงทุกบรรทัด', async ({ s }) => {
    const staff = await s.open('staff1');
    const files = statusFiles({ OK: 7, WARN: 2, ALERT: 1, INVALID: 2, ERROR: 1 });
    await submit(staff, files, { expect: 'accepted' });
    await waitFinal(staff, 13);

    const rev = await s.open('reviewer1');
    await rev.goto('/report');
    const today = todayBangkok();
    await expect(rev.getByTestId('report-date')).toHaveValue(today);
    await expect(rev.getByTestId('report-row').and(rev.locator('[data-unit="U1"]'))).toHaveAttribute('data-total', '13');
    const [dl] = await Promise.all([
      rev.waitForEvent('download', { timeout: 30_000 }),
      rev.getByTestId('report-export-csv').click(),
    ]);
    const text = fs.readFileSync((await dl.path())!, 'utf8').replace(/^﻿/, '');
    const lines = text.split(/\r?\n/).filter(l => l.trim() !== '');
    expect(lines).toEqual([
      'date,unit,total,ok,warn,alert,invalid,error,ok_rate',
      `${today},U1,13,7,2,1,2,1,70.0`,
      `${today},U2,0,0,0,0,0,0,NA`,
    ]);
  });
});

// ====================================================================================
test.describe('G12 · สิทธิ์', () => {
  test.beforeAll(async ({ browser }) => {
    ensureFixtures();
    await resetAll();
    await withSessions(browser, async s => {
      const staff1 = await s.open('staff1');
      await submit(staff1, g1Files(3), { expect: 'accepted' });
      await waitFinal(staff1, 3);
      const staff2 = await s.open('staff2');
      await submit(staff2, [fx('kA_f90_d100_4.jpg')], { expect: 'accepted' });
      await waitFinal(staff2, 1);
    });
  });

  test('TC-G12-1 · staff2 เปิด /results หลัง staff1 ส่ง 3 รูป → ไม่มีแถว U1', async ({ s }) => {
    const page = await s.open('staff2');
    await page.goto('/results');
    await expect(page.getByTestId('result-row').and(page.locator('[data-unit="U2"]'))).toHaveCount(1);
    await page.waitForTimeout(2_500);
    await expect(page.getByTestId('result-row').and(page.locator('[data-unit="U1"]'))).toHaveCount(0);
  });

  test('TC-G12-2 · reviewer1 เปิด /results → เห็นทั้ง U1 และ U2', async ({ s }) => {
    const page = await s.open('reviewer1');
    await page.goto('/results');
    await expect(page.getByTestId('result-row').and(page.locator('[data-unit="U1"]'))).toHaveCount(3);
    await expect(page.getByTestId('result-row').and(page.locator('[data-unit="U2"]'))).toHaveCount(1);
  });

  test('TC-G12-3 · admin1 · /submit · POST /api/batches · POST override · /report → 403 หรือ /login', async ({ s }) => {
    const rev = await s.open('reviewer1');
    const id = await itemIdOf(rev, 'kA_f90_d100_1.jpg');
    const page = await s.open('admin1');
    await expectPageDenied(page, '/submit');
    await expectPageDenied(page, '/report');
    const f = fx('kA_f90_d100_5.jpg');
    const batch = await page.request.post('/api/batches', {
      multipart: { 'files[]': { name: f.name, mimeType: f.mimeType, buffer: f.buffer }, urgent: 'false' },
    });
    expectApiDenied(batch, 'POST /api/batches');
    const ov = await page.request.post(`/api/items/${id}/override`, { data: { status: 'WARN', reason: 'หมวดผิด1234' } });
    expectApiDenied(ov, 'POST /api/items/{id}/override');
    // ไม่มีรายการใหม่ถูกบันทึก
    await rev.goto('/results');
    await expectRowCountStays(rev, 4);
  });

  test('TC-G12-4 · staff1 · /telemetry · /report → 403 หรือ /login', async ({ s }) => {
    const page = await s.open('staff1');
    await expectPageDenied(page, '/telemetry');
    await expectPageDenied(page, '/report');
  });

  test('TC-G12-5 · ยังไม่เข้าสู่ระบบ · /results → /login · GET /api/items → 401', async ({ s }) => {
    const page = await s.open();
    await page.goto('/results');
    await expect(page).toHaveURL(/\/login/);
    const r = await page.request.get('/api/items', { maxRedirects: 0 });
    expect(r.status()).toBe(401);
  });
});

// ====================================================================================
test.describe('ส่วน 5 · NGINX จำลองและ Failover', () => {
  test.describe.configure({ mode: 'serial' });
  let ngxRows: Row[] = [];

  test.beforeAll(async () => { ensureFixtures(); await resetAll(); });

  test('TC-NGX-1 · 30 รูป → upstream-row 2 แถว data-count > 0 · ล็อกมี 2 upstream + ป้าย', async ({ s }) => {
    const staff = await s.open('staff1');
    await submit(staff, g1Files(30), { expect: 'accepted' });
    ngxRows = await waitFinal(staff, 30, 60_000);
    expect(ngxRows.every(r => r.status === 'OK')).toBe(true);
    expect(new Set(ngxRows.map(r => r.upstream)).size, 'data-upstream ของแถวมาจาก 2 upstream').toBeGreaterThanOrEqual(2);

    const admin = await s.open('admin1');
    await admin.goto('/telemetry');
    await expect(admin.getByTestId('telemetry-pending')).toBeVisible();
    await expect
      .poll(async () => {
        await admin.reload();
        const ups = await readUpstreams(admin);
        return ups.length === 2 && ups.every(u => u.count > 0 && u.state === 'up');
      }, { timeout: 30_000, message: 'upstream-row 2 แถว · data-count > 0 · up' })
      .toBe(true);
    await expect(admin.getByTestId('telemetry-pending')).toContainText('0');

    await expect.poll(() => {
      const tagged = readNginxLog().filter(l => l.tag === TAG);
      return new Set(tagged.flatMap(l => l.upstreams)).size;
    }, { timeout: 15_000, message: `${NGINX_LOG} ต้องมี 2 ที่อยู่ upstream และป้าย ${TAG}` }).toBeGreaterThanOrEqual(2);
  });

  test('TC-NGX-4 · data-request-id ตรงกับคอลัมน์แรกในล็อก 1 : 1', async () => {
    expect(ngxRows).toHaveLength(30);
    const ids = ngxRows.map(r => r.requestId);
    expect(ids.every(id => id !== '')).toBe(true);
    expect(new Set(ids).size, 'request id ไม่ซ้ำกัน').toBe(30);
    const count = new Map<string, number>();
    for (const l of readNginxLog()) count.set(l.id, (count.get(l.id) ?? 0) + 1);
    for (const r of ngxRows) expect(count.get(r.requestId) ?? 0, `${r.item} · ${r.requestId}`).toBe(1);
  });

  test('TC-NGX-3 · POST ไป nginx:8080 โดยไม่ใส่ Authorization → 401', async () => {
    test.skip(NO_DOCKER, 'E2E_NO_DOCKER=1');
    let code: string;
    try {
      code = compose(['exec', '-T', 'web', 'curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', '-X', 'POST',
        'http://nginx:8080/v1/chat/completions']).trim();
    } catch {
      // image ของ web ไม่มี curl → ใช้ fetch ของ Node ในคอนเทนเนอร์เดียวกัน
      code = compose(['exec', '-T', 'web', 'node', '-e',
        "fetch('http://nginx:8080/v1/chat/completions',{method:'POST'}).then(r=>process.stdout.write(String(r.status)))"]).trim();
    }
    expect(code).toBe('401');
  });

  test('TC-NGX-5 · stream: true ผ่าน NGINX → chunk ทยอยมา · จบด้วย [DONE] · มี usage.completion_tokens', async () => {
    test.skip(NO_DOCKER, 'E2E_NO_DOCKER=1');
    const conf = fs.readFileSync(path.join(APP_DIR, 'nginx', 'nginx.mock.conf'), 'utf8');
    expect(conf).toMatch(/proxy_buffering\s+off/);
    const img = fx('kA_f90_d100.jpg').buffer.toString('base64');
    const script = `(async () => {
      const t0 = Date.now();
      const r = await fetch('http://nginx:8080/v1/chat/completions', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + process.env.AI_API_KEY, 'Content-Type': 'application/json',
                   'X-Item-Name': 'kA_f90_d100.jpg', 'X-Attempt': '1' },
        body: JSON.stringify({ model: process.env.AI_MODEL || 'trained',
          messages: [{ role: 'user', content: [
            { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,${img}' } },
            { type: 'text', text: 'Label this product.' }] }],
          temperature: 0, max_tokens: 160, logprobs: true, top_logprobs: 1,
          stream: true, stream_options: { include_usage: true } }) });
      const dec = new TextDecoder(); let buf = ''; const reads = [];
      for await (const ch of r.body) { buf += dec.decode(ch, { stream: true }); reads.push(Date.now() - t0); }
      const events = buf.split('\\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trim());
      let usage = null;
      for (const e of events) { if (e === '[DONE]') continue; try { const j = JSON.parse(e); if (j.usage && j.usage.completion_tokens != null) usage = j.usage; } catch {} }
      process.stdout.write(JSON.stringify({ status: r.status, ctype: r.headers.get('content-type'),
        reads: reads.length, spanMs: reads.length ? reads[reads.length - 1] - reads[0] : 0,
        events: events.length, last: events[events.length - 1], usage }));
    })().catch(e => { process.stdout.write(JSON.stringify({ error: String(e) })); });`;
    const out = JSON.parse(compose(['exec', '-T', 'web', 'node', '-e', script]));
    test.info().annotations.push({ type: 'stream', description: JSON.stringify({ ...out, usage: undefined }) });
    expect(out.error).toBeUndefined();
    expect(out.status).toBe(200);
    expect(String(out.ctype)).toContain('text/event-stream');
    expect(out.events, 'มี chunk ข้อมูลอย่างน้อย 2 ก้อนก่อน [DONE]').toBeGreaterThanOrEqual(3);
    expect(out.last).toBe('[DONE]');
    expect(typeof out.usage?.completion_tokens).toBe('number');
    expect(out.usage.completion_tokens).toBeGreaterThan(0);
  });

  test('TC-NGX-2 · stop mock-ai-1 → รอ 10 วินาที → ส่ง 20 รูป → ครบไม่มี ERROR · mock-ai-1 down', async ({ s }) => {
    test.skip(NO_DOCKER, 'E2E_NO_DOCKER=1');
    test.setTimeout(300_000);
    const ip1 = containerIp('mock-ai-1');
    try {
      compose(['stop', 'mock-ai-1']);
      await new Promise(r => setTimeout(r, 10_000));
      const staff = await s.open('staff1');
      const files = range(1, 20).map(i => fx(`kA_f90_d100_${i}.jpg`, `kA_f90_d100_fo${i}.jpg`));
      await submit(staff, files, { expect: 'accepted' });
      const rows = await waitFinal(staff, 50, 120_000);
      const fo = rows.filter(r => r.item.startsWith('kA_f90_d100_fo'));
      expect(fo).toHaveLength(20);
      expect(fo.filter(r => r.status === 'ERROR'), 'ไม่มี ERROR').toHaveLength(0);
      expect(fo.every(r => r.status === 'OK')).toBe(true);

      const admin = await s.open('admin1');
      await admin.goto('/telemetry');
      await expect
        .poll(async () => {
          await admin.reload();
          const ups = await readUpstreams(admin);
          return ups.find(u => u.upstream.split(',').map(x => x.trim()).some(x => x.startsWith(`${ip1}:`)))?.state ?? 'missing';
        }, { timeout: 45_000, message: `upstream-row ของ mock-ai-1 (${ip1}) ต้อง data-state="down"` })
        .toBe('down');
    } finally {
      compose(['start', 'mock-ai-1']);
    }
  });
});

// ====================================================================================
// D2 · Test Case เพิ่มจาก TEST-PLAN (SEC · EXP · AI · DASH)
test.describe('D2 · ความปลอดภัย · ข้อสังเกตจากการสำรวจ', () => {
  test.beforeAll(async () => { ensureFixtures(); await resetAll(); });
  test.beforeEach(async () => { await resetAll(); });

  test('TC-SEC-1 · cookie HttpOnly + SameSite=Lax · API ทดสอบไม่มี X-Test-Key → 403', async ({ s }) => {
    const page = await s.open('staff1');
    const cookies = await page.context().cookies();
    expect(cookies.length).toBeGreaterThan(0);
    for (const c of cookies) {
      expect(c.httpOnly, c.name).toBe(true);
      expect(c.sameSite, c.name).toBe('Lax');
    }
    expect(await page.evaluate(() => document.cookie)).toBe('');
    for (const p of ['/api/test/reset', '/api/test/dispatcher']) {
      const r = await page.request.post(p, { data: { paused: false } });
      expect(r.status(), p).toBe(403);
    }
  });

  test('TC-EXP-1 · fail2 ปนในลำดับ 4 : 1 → seq ไม่เปลี่ยนหลังลองซ้ำ · fail2 OK(3)', async ({ s }) => {
    const staff = await s.open('staff1');
    await setPaused(true);
    await submit(staff, [fx('kA_f90_d100_fail2.jpg'), fx('kA_f90_d100_n01.jpg')], { expect: 'accepted' });
    await submit(staff, range(1, 5).map(i => fx(`kA_f90_d100_ua${i}.jpg`)), { urgent: true, expect: 'accepted' });
    await setPaused(false);
    const rows = await waitFinal(staff, 7);
    const bySeq = [...rows].sort((a, b) => +a.seq - +b.seq);
    expect(bySeq.map(r => (r.urgent === 'true' ? 'U' : 'N')).join('')).toBe('UUUUNUN');
    const f2 = one(rows, 'kA_f90_d100_fail2.jpg');
    expect(f2.status).toBe('OK');
    expect(f2.attempts).toBe('3');
    expect(f2.seq).toBe('5');
    // seq ไม่เปลี่ยนเมื่อรีเฟรชซ้ำ (ตั้งครั้งเดียวตอนหยิบครั้งแรก)
    await staff.reload();
    expect(one(await readRows(staff), 'kA_f90_d100_fail2.jpg').seq).toBe('5');
  });

  test('TC-EXP-2 · คิวปกติ 200 → ส่ง 1 รูปผ่าน /submit → submit-error บอกเวลาเท่ากับ Retry-After', async ({ s }) => {
    test.setTimeout(300_000);
    const staff = await s.open('staff1');
    await setPaused(true);
    await submitMany(staff, [...qFiles(30), ...qFiles(30), ...qFiles(30), ...qFiles(30), ...qFiles(30), ...qFiles(30), ...qFiles(20)]);
    const r = await submit(staff, [fx('kA_f90_d100.jpg')], { expect: 'rejected', needResponse: true });
    expect(r.status).toBe(429);
    expect(r.retryAfter).toBe(String(retryAfterOf(200, 1)));
    await expect(staff.getByTestId('submit-error')).toContainText(String(retryAfterOf(200, 1)));
    await setPaused(false);
  });
});

test.describe('D2 · สคริปต์ AI และ Dashboard แบบไม่ใช้ GPU', () => {
  /** รันสคริปต์ Python ใน app/ · ถ้าล้มให้ error มีท้าย stdout/stderr (ไม่ใช่แค่ "Command failed") */
  const run = (args: string[], env: Record<string, string> = {}, timeout = 180_000): string => {
    try {
      return execFileSync(PYTHON, args, { cwd: APP_DIR, env: { ...process.env, ...env }, timeout, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      const x = e as { status?: number; signal?: string; stdout?: string; stderr?: string };
      const tail = `${x.stdout ?? ''}\n${x.stderr ?? ''}`.trim().split('\n').slice(-25).join('\n');
      throw new Error(`${PYTHON} ${args.join(' ')} → exit ${x.status ?? x.signal}\n${tail}`);
    }
  };

  test('TC-AI-1 · train.py --dry-run → train-log · val-log · train-config (seed · image_size)', async ({ s }) => {
    // แยกโฟลเดอร์ผลต่อการรัน (ค่าตั้งต้นของ dry-run คือ /tmp/shopsnap-train-dryrun ที่ใช้ร่วมกัน)
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-ai1-'));
    const dir = path.join(tmp, 'results', 'train');
    try {
      const out = run(['ai/train/train.py', '--dry-run', '--dry-run-steps', '20', '--out-dir', dir, '--work-dir', path.join(tmp, 'work')], {
        NONCE: '26wzgy4vof17', HW_TAG: TAG, HW_RESULTS: path.join(tmp, 'results'), HW_DATA: path.join(tmp, 'data'),
      });
      expect(out).toContain('DRY-RUN OK');
      expect(out).toContain(`-> ${dir}/{train-log`);
      const log = fs.readFileSync(path.join(dir, 'train-log.csv'), 'utf8').trim().split('\n');
      expect(log[0]).toContain('step');
      expect(log.length).toBe(21);
      expect(fs.existsSync(path.join(dir, 'val-log.csv'))).toBe(true);
      const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'train-config.json'), 'utf8'));
      expect(cfg.seed).toBe(3029170927);
      expect(cfg.image_size).toBe(384);
      // หลักฐานบนหน้าจอ: แสดง 6 บรรทัดแรกของ train-log.csv
      const page = await s.open();
      await page.setContent(`<pre style="font:16px monospace;padding:24px">${['$ python3 ai/train/train.py --dry-run --dry-run-steps 20', ...out.trim().split('\n').slice(-6), '', '# train-log.csv', ...log.slice(0, 6), '', '# train-config.json', JSON.stringify({ seed: cfg.seed, image_size: cfg.image_size, tag: cfg.tag })].join('\n').replace(/</g, '&lt;')}</pre>`);
      await page.waitForTimeout(1500);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('TC-AI-2 · pytest ai/ → ผ่านทั้งหมด', async ({ s }) => {
    test.setTimeout(300_000);
    const out = run(['-m', 'pytest', '-q', 'ai/'], {}, 280_000);
    const sum = out.trim().split('\n').pop()!;
    test.info().annotations.push({ type: 'pytest', description: sum });
    expect(sum).toMatch(/\d+ passed/);
    expect(sum).not.toMatch(/failed|error/);
    const page = await s.open();
    await page.setContent(`<pre style="font:16px monospace;padding:24px">$ python3 -m pytest -q ai/\n${out.trim().split('\n').slice(-12).join('\n').replace(/</g, '&lt;')}</pre>`);
    await page.waitForTimeout(1500);
  });

  test('TC-DASH-1 · feed.py --dry-run → หน้า 4 ช่อง · จุด train loss เพิ่มใน 10 วินาที · ไม่มี error ใน console', async ({ s }) => {
    test.setTimeout(120_000);
    const port = 8765; // ตามแผน (feed.py ผูกกับ 127.0.0.1 เท่านั้น)
    const p = spawn(PYTHON, ['dashboard/feed.py', '--dry-run', '--port', String(port)], {
      cwd: APP_DIR, env: { ...process.env, NONCE: '26wzgy4vof17', HW_TAG: TAG }, stdio: 'ignore',
    });
    try {
      const page = await s.open();
      const errors: string[] = [];
      page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
      await expect.poll(async () => page.goto(`http://127.0.0.1:${port}/`).then(r => r?.status() ?? 0, () => 0), { timeout: 30_000 }).toBe(200);
      for (const id of ['p-vast', 'p-gpu', 'p-curves', 'p-eval']) await expect(page.locator(`#${id}`)).toBeVisible();
      await expect(page.locator('#tag')).toContainText(TAG);
      // กราฟ train loss มีจุดเพิ่มขึ้นภายใน 10 วินาที (ตามแผน)
      const nLoss = async () => {
        const st = await page.request.get(`http://127.0.0.1:${port}/api/state`).then(r => r.json());
        expect(st.tag).toBe(TAG);
        return (st.train?.points?.train_loss ?? []).length as number;
      };
      const n0 = await nLoss();
      await expect.poll(nLoss, { timeout: 10_000, message: 'train.points.train_loss ต้องเพิ่มขึ้น' }).toBeGreaterThan(n0);
      await page.waitForTimeout(2000);
      expect(errors, errors.join('\n')).toHaveLength(0);
    } finally {
      p.kill();
    }
  });
});
