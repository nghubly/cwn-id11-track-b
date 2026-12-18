// Dispatcher unit tests with a fake upstream (TC-G4-* · TC-G5-* · DESIGN 5.1 · 6.3–6.5 · 7 part 3).
// The Postgres part (real pick_next · reset) runs only when TEST_DATABASE_URL is set (9 tests), e.g.
//   docker run -d --rm --name pgt -e POSTGRES_PASSWORD=t -e POSTGRES_DB=t -p 127.0.0.1:55437:5432 postgres:16-alpine
//   TEST_DATABASE_URL=postgres://postgres:t@127.0.0.1:55437/t npx vitest run tests/dispatcher.test.ts   → 71/71

import { spawnSync } from 'node:child_process';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtemp, mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Pool } from 'pg';
import {
  DEFAULT_SYSTEM_PROMPT,
  Dispatcher,
  PgStore,
  STALE_AFTER_S,
  attemptRows,
  buildRequestBody,
  callUpstream,
  DEFAULT_IMAGE_SIZE,
  JPEG_QUALITY,
  configFromEnv,
  encodeImageBytes,
  handleTestDispatcher,
  imageSizeFromEnv,
  loadSharp,
  resizeForModel,
  resizedDims,
  handleTestReset,
  loadSystemPrompt,
  resetAll,
  setPaused,
  splitUpstream,
  testApiDenied,
  type AttemptRow,
  type DispatchStore,
  type DispatcherConfig,
  type FetchFn,
  type ItemResult,
  type PickedItem,
  type SharpFactory,
} from '../lib/dispatcher';
import { MAX_ATTEMPTS, MAX_URGENT_STREAK, RETRY_BACKOFF_MS, UPSTREAM_ABORT_MS } from '../lib/rules';
import * as imageLib from '../lib/image';
import { mockCompletion } from './mock-sim';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const IMG = 'data:image/jpeg;base64,/9j/AA==';
const quietLog = { info: () => {}, warn: () => {}, error: () => {} };

function cfg(over: Partial<DispatcherConfig> = {}): DispatcherConfig {
  return {
    baseUrl: 'http://nginx:8080',
    apiKey: 'mock-key',
    model: 'trained',
    concurrency: 8,
    maxStreak: MAX_URGENT_STREAK,
    systemPrompt: 'SYS',
    idlePollMs: 2,
    staleAfterS: STALE_AFTER_S,
    staleScanMs: 30_000,
    ...over,
  };
}

interface MemItem extends PickedItem {
  recv_no: number;
  status: string;
  picked_at: number | null;
  result?: ItemResult;
}

/** In-memory Outbox that mirrors pick_next() of 001_init.sql. */
class MemStore implements DispatchStore {
  items: MemItem[] = [];
  attempts: AttemptRow[] = [];
  paused = false;
  streak = 0;
  pickArgs: number[] = [];
  requeueArgs: number[] = [];
  private recv = 0;

  add(name: string, urgent: boolean, over: Partial<MemItem> = {}): MemItem {
    const it: MemItem = {
      id: `id-${++this.recv}`,
      recv_no: this.recv,
      item_name: name,
      file_path: `/data/uploads/b/${name}`,
      urgent,
      width: 60,
      height: 80,
      attempts: 0,
      seq: null,
      status: 'QUEUED',
      picked_at: null,
      ...over,
    };
    this.items.push(it);
    return it;
  }

  get(name: string): MemItem {
    const it = this.items.find((i) => i.item_name === name);
    if (!it) throw new Error(name);
    return it;
  }

  async pickNext(maxStreak: number): Promise<PickedItem | null> {
    this.pickArgs.push(maxStreak);
    await Promise.resolve();
    if (this.paused) return null;
    const q = this.items.filter((i) => i.status === 'QUEUED').sort((a, b) => a.recv_no - b.recv_no);
    const u = q.find((i) => i.urgent);
    const n = q.find((i) => !i.urgent);
    let pick: MemItem | undefined;
    if (this.streak < maxStreak) pick = u;
    if (!pick) pick = n;
    if (!pick && this.streak >= maxStreak) pick = u;
    if (!pick) return null;
    pick.status = 'PROCESSING';
    pick.picked_at = Date.now();
    pick.seq ??= Math.max(0, ...this.items.map((i) => i.seq ?? 0)) + 1;
    this.streak = pick.urgent ? this.streak + 1 : 0;
    return { ...pick };
  }

  async setAttempts(id: string, n: number): Promise<boolean> {
    const it = this.items.find((i) => i.id === id);
    if (!it || it.status !== 'PROCESSING') return false;
    it.attempts = n;
    return true;
  }

  async addAttempts(rows: AttemptRow[]): Promise<void> {
    this.attempts.push(...rows);
  }

  async finish(id: string, r: ItemResult): Promise<boolean> {
    const it = this.items.find((i) => i.id === id);
    if (!it || it.status !== 'PROCESSING') return false;
    it.status = r.status;
    it.result = r;
    return true;
  }

  async requeueStale(olderThanS: number): Promise<number> {
    this.requeueArgs.push(olderThanS);
    let n = 0;
    for (const it of this.items) {
      if (it.status === 'PROCESSING' && it.picked_at !== null && Date.now() - it.picked_at > olderThanS * 1000) {
        it.status = 'QUEUED';
        n++;
      }
    }
    return n;
  }
}

interface SeenRequest {
  url: string;
  headers: Headers;
  body: any;
}

/** Minimal Response stand-in (no undici stream internals → safe with fake timers). */
function fakeResponse(status: number, body: string, headers: Record<string, string> = {}): Response {
  return { status, headers: new Headers(headers), text: async () => body } as unknown as Response;
}

type Reply = { status?: number; body?: unknown; raw?: string; headers?: Record<string, string>; delayMs?: number };

/**
 * Fake NGINX + mock-ai: answers like DESIGN 7 part 3 (poison · fail2 · 401) unless `override` returns a reply.
 * X-Upstream alternates between 2 upstreams · X-Request-Id is a counter.
 */
function fakeUpstream(override?: (req: { name: string; attempt: number; n: number }) => Reply | undefined) {
  const seen: SeenRequest[] = [];
  let n = 0;
  const fetchFn: FetchFn = (url, init) => {
    const headers = new Headers(init.headers as HeadersInit);
    seen.push({ url, headers, body: JSON.parse(String(init.body)) });
    n++;
    const name = decodeURIComponent(headers.get('x-item-name') ?? '');
    const attempt = Number(headers.get('x-attempt'));
    let reply = override?.({ name, attempt, n });
    if (!reply) {
      if (headers.get('authorization') !== 'Bearer mock-key') reply = { status: 401, raw: '401' };
      else if (/poison/i.test(name) || (/fail2/i.test(name) && attempt <= 2)) reply = { status: 500, body: { error: 'mock failure' } };
      else reply = { status: 200, body: mockCompletion(name) };
    }
    const r = reply;
    const hdrs = {
      'X-Request-Id': `req-${String(n).padStart(4, '0')}`,
      'X-Upstream': n % 2 ? '172.18.0.5:9000' : '172.18.0.6:9000',
      ...r.headers,
    };
    const text = r.raw ?? JSON.stringify(r.body ?? {});
    const res = fakeResponse(r.status ?? 200, text, hdrs);
    if (!r.delayMs) return Promise.resolve(res);
    return new Promise<Response>((resolve, reject) => {
      const t = setTimeout(() => resolve(res), r.delayMs);
      init.signal?.addEventListener('abort', () => {
        clearTimeout(t);
        reject(new DOMException('This operation was aborted', 'AbortError'));
      });
    });
  };
  return { fetch: fetchFn, seen };
}

function makeDispatcher(store: DispatchStore, fetchFn: FetchFn, over: Partial<DispatcherConfig> = {}, sleeps: number[] = []) {
  return new Dispatcher(cfg(over), {
    store,
    fetch: fetchFn,
    encodeImage: async () => IMG,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    log: quietLog,
  });
}

async function until(cond: () => boolean | Promise<boolean>, timeoutMs = 5000): Promise<void> {
  const t0 = Date.now();
  while (!(await cond())) {
    if (Date.now() - t0 > timeoutMs) throw new Error('timeout waiting for condition');
    await new Promise((r) => setTimeout(r, 5));
  }
}

const FINAL = new Set(['OK', 'WARN', 'ALERT', 'INVALID', 'ERROR']);

function pattern(items: { urgent: boolean; seq: number | null }[]): string {
  return [...items].sort((a, b) => Number(a.seq) - Number(b.seq)).map((i) => (i.urgent ? 'U' : 'N')).join(' ');
}

// ---------------------------------------------------------------------------
// DESIGN 5.1 · request
// ---------------------------------------------------------------------------

describe('request body and headers (DESIGN 5.1)', () => {
  it('body has exactly the DESIGN 5.1 fields', () => {
    expect(buildRequestBody('trained', 'SYS', IMG)).toEqual({
      model: 'trained',
      messages: [
        { role: 'system', content: 'SYS' },
        {
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: IMG } },
            { type: 'text', text: 'Label this product.' },
          ],
        },
      ],
      temperature: 0,
      max_tokens: 160,
      logprobs: true,
      top_logprobs: 1,
      stream: false,
    });
  });

  it('POSTs to {AI_BASE_URL}/v1/chat/completions with Bearer key, X-Attempt, URL-encoded X-Item-Name', async () => {
    const store = new MemStore();
    store.add('kA_f90_d100 ชุด#1.jpg', false);
    const up = fakeUpstream();
    const d = makeDispatcher(store, up.fetch, { model: 'my-model', systemPrompt: 'PROMPT' });
    const item = (await store.pickNext(MAX_URGENT_STREAK))!;
    await d.processItem(item);
    expect(up.seen).toHaveLength(1);
    const req = up.seen[0];
    expect(req.url).toBe('http://nginx:8080/v1/chat/completions');
    expect(req.headers.get('authorization')).toBe('Bearer mock-key');
    expect(req.headers.get('content-type')).toBe('application/json');
    expect(req.headers.get('x-attempt')).toBe('1');
    expect(req.headers.get('x-item-name')).toBe(encodeURIComponent('kA_f90_d100 ชุด#1.jpg'));
    expect(req.body).toEqual(buildRequestBody('my-model', 'PROMPT', IMG));
  });

  it('configFromEnv reads AI_BASE_URL · AI_API_KEY · AI_MODEL · DISPATCH_CONCURRENCY', () => {
    const c = configFromEnv({
      AI_BASE_URL: 'http://1.2.3.4:18080/',
      AI_API_KEY: 'k',
      AI_MODEL: 'trained',
      DISPATCH_CONCURRENCY: '3',
    } as NodeJS.ProcessEnv);
    expect(c.baseUrl).toBe('http://1.2.3.4:18080');
    expect(c.apiKey).toBe('k');
    expect(c.model).toBe('trained');
    expect(c.concurrency).toBe(3);
    expect(c.maxStreak).toBe(MAX_URGENT_STREAK);
    expect(c.systemPrompt).toBe(DEFAULT_SYSTEM_PROMPT);
    expect(configFromEnv({} as NodeJS.ProcessEnv).concurrency).toBe(8);
    expect(configFromEnv({} as NodeJS.ProcessEnv).baseUrl).toBe('http://nginx:8080');
  });

  it('system prompt: PROMPT_FILE when present · default (4 JSON fields) otherwise', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'b07-prompt-'));
    const f = path.join(dir, 'prompt.md');
    await writeFile(f, '  Trained prompt with labels.json values  \n');
    expect(loadSystemPrompt(f)).toBe('Trained prompt with labels.json values');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(loadSystemPrompt(path.join(dir, 'missing.md'))).toBe(DEFAULT_SYSTEM_PROMPT);
    expect(loadSystemPrompt(undefined)).toBe(DEFAULT_SYSTEM_PROMPT);
    for (const k of ['"category"', '"gender"', '"colour"', '"description"', 'JSON']) expect(DEFAULT_SYSTEM_PROMPT).toContain(k);
  });
});

// ---------------------------------------------------------------------------
// G5 · retries (TC-G5-*)
// ---------------------------------------------------------------------------

describe('G5 · retry up to 3 times inside the worker', () => {
  it('TC-G5-1 · fail2 → OK attempts 3 · poison → ERROR attempts 3 · normal → OK attempts 1', async () => {
    const store = new MemStore();
    store.add('kA_f90_d100_fail2.jpg', false);
    store.add('kA_f90_d100_poison.jpg', false);
    store.add('kA_f90_d100.jpg', false);
    const up = fakeUpstream();
    const d = makeDispatcher(store, up.fetch);
    await d.start();
    await until(() => store.items.every((i) => FINAL.has(i.status)));
    await d.stop();

    expect([store.get('kA_f90_d100_fail2.jpg').status, store.get('kA_f90_d100_fail2.jpg').attempts]).toEqual(['OK', 3]);
    expect([store.get('kA_f90_d100_poison.jpg').status, store.get('kA_f90_d100_poison.jpg').attempts]).toEqual(['ERROR', 3]);
    expect([store.get('kA_f90_d100.jpg').status, store.get('kA_f90_d100.jpg').attempts]).toEqual(['OK', 1]);
    // X-Attempt 1..3 for fail2 · total calls = 3 + 3 + 1
    const fail2Attempts = up.seen.filter((s) => s.headers.get('x-item-name')!.includes('fail2')).map((s) => s.headers.get('x-attempt'));
    expect(fail2Attempts).toEqual(['1', '2', '3']);
    expect(up.seen).toHaveLength(7);
    expect(store.attempts).toHaveLength(7);
    expect(store.get('kA_f90_d100_poison.jpg').result).toMatchObject({ status: 'ERROR', category: null, conf_pct: null });
    expect(store.get('kA_f90_d100_poison.jpg').result?.error).toMatch(/attempt 3: HTTP 500/);
  });

  it('TC-G5-2 · 500 once then 200 → normal result with attempts = 2', async () => {
    const store = new MemStore();
    store.add('kA_f90_d100.jpg', false);
    const up = fakeUpstream(({ n }) => (n === 1 ? { status: 500, raw: 'boom' } : undefined));
    const sleeps: number[] = [];
    const d = makeDispatcher(store, up.fetch, {}, sleeps);
    const out = await d.processItem((await store.pickNext(MAX_URGENT_STREAK))!);
    const it = store.get('kA_f90_d100.jpg');
    expect(out).toBe('OK');
    expect(it.attempts).toBe(2);
    expect(it.result).toMatchObject({ status: 'OK', category: 'Apparel', gender: 'Unisex', colour: 'Black', conf_pct: 90, desc_len: 100, error: null });
    expect(store.attempts.map((a) => [a.attempt_no, a.http_status, a.ok])).toEqual([
      [1, 500, false],
      [2, 200, true],
    ]);
    expect(sleeps).toEqual([RETRY_BACKOFF_MS * 1]);
  });

  it('fails twice then succeeds → attempts = 3 · back-off 0.5 s × attempt', async () => {
    const store = new MemStore();
    store.add('kA_f81_d100.jpg', false);
    const up = fakeUpstream(({ n }) => (n <= 2 ? { status: 503, raw: '' } : undefined));
    const sleeps: number[] = [];
    const d = makeDispatcher(store, up.fetch, {}, sleeps);
    expect(await d.processItem((await store.pickNext(MAX_URGENT_STREAK))!)).toBe('OK');
    expect(store.items[0].attempts).toBe(3);
    expect(sleeps).toEqual([500, 1000]);
  });

  it('TC-G5-4 · 200 but content is not JSON 3 times → ERROR attempts = 3 (raw kept)', async () => {
    const store = new MemStore();
    store.add('kA_f90_d100.jpg', false);
    const notJson = {
      choices: [{ message: { content: 'Sure! Here is the label: Apparel' }, logprobs: { content: [{ token: 'Sure', logprob: -0.1 }] } }],
      usage: { completion_tokens: 9 },
    };
    const up = fakeUpstream(() => ({ status: 200, body: notJson }));
    const sleeps: number[] = [];
    const d = makeDispatcher(store, up.fetch, {}, sleeps);
    expect(await d.processItem((await store.pickNext(MAX_URGENT_STREAK))!)).toBe('ERROR');
    const it = store.items[0];
    expect(it.attempts).toBe(3);
    expect(it.result?.status).toBe('ERROR');
    expect(it.result?.raw?.text).toBe('Sure! Here is the label: Apparel');
    expect(store.attempts.map((a) => [a.http_status, a.ok])).toEqual([
      [200, false],
      [200, false],
      [200, false],
    ]);
    expect(up.seen).toHaveLength(MAX_ATTEMPTS);
    expect(sleeps).toEqual([500, 1000]);
  });

  it('missing field (TC-ANS-3 shape) · body not JSON · empty logprobs → not a success', async () => {
    const cases: Reply[] = [
      { status: 200, body: { choices: [{ message: { content: '{"category": "Footwear", "gender": "Men"}' }, logprobs: { content: [{ token: '{"category": "Footwear", "gender": "Men"}', logprob: 0 }] } }] } },
      { status: 200, raw: '<html>bad gateway</html>' },
      { status: 200, body: { choices: [{ message: { content: mockCompletion('kA_f90_d100').choices[0].message.content }, logprobs: null }] } },
    ];
    for (const reply of cases) {
      const store = new MemStore();
      store.add('kA_f90_d100.jpg', false);
      const d = makeDispatcher(store, fakeUpstream(() => reply).fetch);
      expect(await d.processItem((await store.pickNext(MAX_URGENT_STREAK))!)).toBe('ERROR');
      expect(store.items[0].attempts).toBe(3);
    }
  });

  it('connection refused → not a success, attempt row with upstream NULL and http_status NULL', async () => {
    const store = new MemStore();
    store.add('kA_f90_d100.jpg', false);
    const refuse: FetchFn = async () => {
      throw new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED 10.0.0.1:8080') });
    };
    const d = makeDispatcher(store, refuse);
    expect(await d.processItem((await store.pickNext(MAX_URGENT_STREAK))!)).toBe('ERROR');
    expect(store.attempts).toHaveLength(3);
    for (const a of store.attempts) expect(a).toMatchObject({ upstream: null, request_id: null, http_status: null, ok: false });
    expect(store.attempts[0].error).toMatch(/ECONNREFUSED/);
  });

  it('401 (wrong API key) counts as a failure and is retried', async () => {
    const store = new MemStore();
    store.add('kA_f90_d100.jpg', false);
    const d = makeDispatcher(store, fakeUpstream().fetch, { apiKey: 'wrong' });
    expect(await d.processItem((await store.pickNext(MAX_URGENT_STREAK))!)).toBe('ERROR');
    expect(store.attempts.map((a) => a.http_status)).toEqual([401, 401, 401]);
  });

  it('never more than 3 calls in total: an item requeued with attempts = 2 gets 1 more call', async () => {
    const store = new MemStore();
    store.add('kA_f90_d100_poison.jpg', false, { attempts: 2, seq: 7 });
    const up = fakeUpstream();
    const d = makeDispatcher(store, up.fetch);
    expect(await d.processItem((await store.pickNext(MAX_URGENT_STREAK))!)).toBe('ERROR');
    expect(up.seen.map((s) => s.headers.get('x-attempt'))).toEqual(['3']);
    expect(store.items[0].attempts).toBe(3);
    expect(store.items[0].seq).toBe(7);
  });

  it('TC-G5-5 · a new item for the same picture is independent of the old ERROR item', async () => {
    const store = new MemStore();
    store.add('kA_f90_d100_poison.jpg', false);
    const up = fakeUpstream();
    const d = makeDispatcher(store, up.fetch);
    await d.processItem((await store.pickNext(MAX_URGENT_STREAK))!);
    store.add('kA_f90_d100.jpg', false);
    await d.processItem((await store.pickNext(MAX_URGENT_STREAK))!);
    expect(store.items.map((i) => [i.item_name, i.status, i.attempts])).toEqual([
      ['kA_f90_d100_poison.jpg', 'ERROR', 3],
      ['kA_f90_d100.jpg', 'OK', 1],
    ]);
  });

  it('image that cannot be prepared → ERROR without calling the upstream', async () => {
    const store = new MemStore();
    store.add('kA_f90_d100.jpg', false);
    const up = fakeUpstream();
    const d = new Dispatcher(cfg(), {
      store,
      fetch: up.fetch,
      encodeImage: async () => {
        throw new Error('ENOENT');
      },
      sleep: async () => {},
      log: quietLog,
    });
    expect(await d.processItem((await store.pickNext(MAX_URGENT_STREAK))!)).toBe('ERROR');
    expect(up.seen).toHaveLength(0);
    expect(store.items[0].result?.error).toMatch(/image: ENOENT/);
  });

  it('item deleted mid-flight (reset) → GONE, nothing written', async () => {
    const store = new MemStore();
    store.add('kA_f90_d100.jpg', false);
    const picked = (await store.pickNext(MAX_URGENT_STREAK))!;
    store.items = [];
    const d = makeDispatcher(store, fakeUpstream().fetch);
    expect(await d.processItem(picked)).toBe('GONE');
  });
});

describe('TC-G5-3 · 60 s limit with a fake clock', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  async function timed(delayMs: number) {
    const up = fakeUpstream(() => ({ status: 200, body: mockCompletion('kA_f90_d100'), delayMs }));
    const p = callUpstream({
      fetch: up.fetch,
      url: 'http://nginx:8080/v1/chat/completions',
      apiKey: 'mock-key',
      body: '{}',
      itemName: 'kA_f90_d100.jpg',
      attempt: 1,
      now: () => Date.now(),
    });
    await vi.advanceTimersByTimeAsync(62_000);
    return p;
  }

  it('abort is set at 60,001 ms', () => {
    expect(UPSTREAM_ABORT_MS).toBe(60_001);
  });

  it('200 at 59 s → success', async () => {
    const r = await timed(59_000);
    expect(r.error).toBeNull();
    expect(r.httpStatus).toBe(200);
    expect(r.latencyMs).toBe(59_000);
  });

  it('200 at exactly 60.000 s → success', async () => {
    const r = await timed(60_000);
    expect(r.error).toBeNull();
    expect(r.latencyMs).toBe(60_000);
  });

  it('200 at 61 s → not a success (aborted at 60,001 ms)', async () => {
    const r = await timed(61_000);
    expect(r.error).toMatch(/timeout/);
    expect(r.httpStatus).toBeNull();
    expect(r.latencyMs).toBe(60_001);
  });

  it('answer complete only after 60 s (clock says 60,000.5 ms) → not a success', async () => {
    let t = 0;
    const r = await callUpstream({
      fetch: async () => fakeResponse(200, JSON.stringify(mockCompletion('kA_f90_d100'))),
      url: 'u',
      apiKey: 'k',
      body: '{}',
      itemName: 'x',
      attempt: 1,
      now: () => {
        const v = t;
        t = 60_000.5;
        return v;
      },
    });
    expect(r.error).toMatch(/timeout/);
  });

  it('61 s on every attempt → ERROR after 3 attempts', async () => {
    const store = new MemStore();
    store.add('kA_f90_d100.jpg', false);
    const up = fakeUpstream(() => ({ status: 200, body: mockCompletion('kA_f90_d100'), delayMs: 61_000 }));
    const d = new Dispatcher(cfg(), {
      store,
      fetch: up.fetch,
      encodeImage: async () => IMG,
      now: () => Date.now(),
      log: quietLog,
    });
    const p = d.processItem((await store.pickNext(MAX_URGENT_STREAK))!);
    await vi.advanceTimersByTimeAsync(3 * 61_000 + 2_000);
    expect(await p).toBe('ERROR');
    expect(store.items[0].attempts).toBe(3);
    expect(store.attempts.map((a) => a.latency_ms)).toEqual([60_001, 60_001, 60_001]);
  });

  it('60 s on attempt 1 → OK with attempts = 1', async () => {
    const store = new MemStore();
    store.add('kA_f90_d100.jpg', false);
    const up = fakeUpstream(() => ({ status: 200, body: mockCompletion('kA_f90_d100'), delayMs: 60_000 }));
    const d = new Dispatcher(cfg(), { store, fetch: up.fetch, encodeImage: async () => IMG, now: () => Date.now(), log: quietLog });
    const p = d.processItem((await store.pickNext(MAX_URGENT_STREAK))!);
    await vi.advanceTimersByTimeAsync(61_000);
    expect(await p).toBe('OK');
    expect(store.items[0].attempts).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// DESIGN 6.5 · attempts rows · request_id / upstream from NGINX headers
// ---------------------------------------------------------------------------

describe('attempts rows and NGINX headers (DESIGN 6.5)', () => {
  it('splitUpstream handles "a, b" and "a : b"', () => {
    expect(splitUpstream('10.0.0.1:9000')).toEqual(['10.0.0.1:9000']);
    expect(splitUpstream('10.0.0.1:9000, 10.0.0.2:9000')).toEqual(['10.0.0.1:9000', '10.0.0.2:9000']);
    expect(splitUpstream('10.0.0.1:9000 : 10.0.0.2:9000')).toEqual(['10.0.0.1:9000', '10.0.0.2:9000']);
    expect(splitUpstream('')).toEqual([]);
    expect(splitUpstream(null)).toEqual([]);
  });

  it('X-Upstream "a, b" → row a with http_status NULL · row b with the real answer · item keeps b', async () => {
    const store = new MemStore();
    store.add('kA_f90_d100.jpg', false);
    const up = fakeUpstream(() => ({
      status: 200,
      body: mockCompletion('kA_f90_d100'),
      headers: { 'X-Upstream': '172.18.0.6:9000, 172.18.0.5:9000', 'X-Request-Id': 'abc123' },
    }));
    const d = makeDispatcher(store, up.fetch);
    expect(await d.processItem((await store.pickNext(MAX_URGENT_STREAK))!)).toBe('OK');
    expect(store.attempts.map((a) => [a.upstream, a.http_status, a.ok, a.request_id, a.attempt_no])).toEqual([
      ['172.18.0.6:9000', null, false, 'abc123', 1],
      ['172.18.0.5:9000', 200, true, 'abc123', 1],
    ]);
    expect(store.items[0].result).toMatchObject({ upstream: '172.18.0.5:9000', request_id: 'abc123' });
  });

  it('request_id and upstream are never invented when NGINX does not send them', async () => {
    const store = new MemStore();
    store.add('kA_f90_d100.jpg', false);
    const up = fakeUpstream(() => ({ status: 200, body: mockCompletion('kA_f90_d100'), headers: { 'X-Upstream': '', 'X-Request-Id': '' } }));
    const d = makeDispatcher(store, up.fetch);
    await d.processItem((await store.pickNext(MAX_URGENT_STREAK))!);
    expect(store.attempts).toEqual([expect.objectContaining({ upstream: null, request_id: null, http_status: 200, ok: true })]);
    expect(store.items[0].result).toMatchObject({ upstream: null, request_id: null });
  });

  it('every attempt is recorded with its own X-Request-Id; item keeps the last one', async () => {
    const store = new MemStore();
    store.add('kA_f90_d100_fail2.jpg', false);
    const up = fakeUpstream();
    const d = makeDispatcher(store, up.fetch);
    await d.processItem((await store.pickNext(MAX_URGENT_STREAK))!);
    expect(store.attempts.map((a) => [a.attempt_no, a.request_id, a.http_status, a.ok])).toEqual([
      [1, 'req-0001', 500, false],
      [2, 'req-0002', 500, false],
      [3, 'req-0003', 200, true],
    ]);
    expect(store.items[0].result?.request_id).toBe('req-0003');
  });

  it('attemptRows with 3 upstreams → 2 NULL rows + 1 real row', () => {
    const rows = attemptRows('i', 2, new Date(0), {
      httpStatus: 502, upstreams: ['a', 'b', 'c'], requestId: 'r', latencyMs: 5, json: undefined, error: 'HTTP 502',
    }, false);
    expect(rows.map((r) => [r.upstream, r.http_status, r.ok, r.attempt_no])).toEqual([
      ['a', null, false, 2],
      ['b', null, false, 2],
      ['c', 502, false, 2],
    ]);
  });
});

// ---------------------------------------------------------------------------
// Status from rules (R1–R4 + G7) via toAnswer + statusOf
// ---------------------------------------------------------------------------

describe('status = statusOf(toAnswer(raw), image size)', () => {
  const cases: [string, { width: number; height: number }, string][] = [
    ['kA_f90_d100.jpg', { width: 60, height: 80 }, 'OK'],
    ['kA_f80_d100.jpg', { width: 60, height: 80 }, 'OK'],
    ['kA_f79_d100.jpg', { width: 60, height: 80 }, 'WARN'],
    ['kA_f49_d100.jpg', { width: 60, height: 80 }, 'ALERT'],
    ['kA_f90_d19.jpg', { width: 60, height: 80 }, 'WARN'],
    ['kP_f90_d100.jpg', { width: 60, height: 80 }, 'WARN'],
    ['kA_f90_d100.jpg', { width: 49, height: 80 }, 'INVALID'],
    ['kA_f40_d100.jpg', { width: 49, height: 80 }, 'INVALID'],
  ];
  it.each(cases)('%s %o → %s', async (name, size, want) => {
    const store = new MemStore();
    store.add(name, false, size);
    const d = makeDispatcher(store, fakeUpstream().fetch);
    expect(await d.processItem((await store.pickNext(MAX_URGENT_STREAK))!)).toBe(want);
    expect(store.items[0].result?.status).toBe(want);
    expect(store.items[0].result?.raw?.logprobs.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// G4 · order 4 : 1 through the workers (TC-G4-*)
// ---------------------------------------------------------------------------

describe('G4 · workers pick with pick_next(MAX_URGENT_STREAK)', () => {
  async function runAll(store: MemStore, concurrency = 8) {
    const d = makeDispatcher(store, fakeUpstream().fetch, { concurrency });
    store.paused = false;
    await d.start();
    await until(() => store.items.every((i) => FINAL.has(i.status)));
    await d.stop();
    return d;
  }

  it('TC-G4-1 · paused → 10 normal + 5 urgent + 5 urgent → resume → U U U U N U U U U N U U N N N N N N N N', async () => {
    const store = new MemStore();
    store.paused = true;
    for (let i = 1; i <= 10; i++) store.add(`kA_f90_d100_n${String(i).padStart(2, '0')}.jpg`, false);
    for (let i = 1; i <= 5; i++) store.add(`kA_f90_d100_ua${i}.jpg`, true);
    for (let i = 1; i <= 5; i++) store.add(`kA_f90_d100_ub${i}.jpg`, true);
    await runAll(store);

    expect(pattern(store.items)).toBe('U U U U N U U U U N U U N N N N N N N N');
    expect(new Set(store.pickArgs)).toEqual(new Set([MAX_URGENT_STREAK]));
    // all urgent seq < 3rd normal seq · each group ordered by receive order
    const normal = store.items.filter((i) => !i.urgent).sort((a, b) => a.seq! - b.seq!);
    const urgent = store.items.filter((i) => i.urgent).sort((a, b) => a.seq! - b.seq!);
    expect(Math.max(...urgent.map((i) => i.seq!))).toBeLessThan(normal[2].seq!);
    expect(normal.map((i) => i.recv_no)).toEqual([...normal].sort((a, b) => a.recv_no - b.recv_no).map((i) => i.recv_no));
    expect(urgent.map((i) => i.item_name)).toEqual([
      ...[1, 2, 3, 4, 5].map((i) => `kA_f90_d100_ua${i}.jpg`),
      ...[1, 2, 3, 4, 5].map((i) => `kA_f90_d100_ub${i}.jpg`),
    ]);
    // never 5 urgent in a row while normal items were waiting
    expect(pattern(store.items).replace(/ /g, '')).not.toMatch(/UUUUU/);
    expect(store.items.map((i) => i.seq).sort((a, b) => a! - b!)).toEqual([...Array(20)].map((_, i) => i + 1));
  });

  it('TC-G4-2 · urgent 5 + 5 only → seq 1–10 back to back', async () => {
    const store = new MemStore();
    store.paused = true;
    for (let i = 1; i <= 10; i++) store.add(`kA_f90_d100_u${i}.jpg`, true);
    await runAll(store);
    expect(store.items.map((i) => i.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('TC-G4-3 · 3 normal in one batch → seq 1–3 in file order', async () => {
    const store = new MemStore();
    store.paused = true;
    for (let i = 1; i <= 3; i++) store.add(`kA_f90_d100_${i}.jpg`, false);
    await runAll(store);
    expect(store.items.map((i) => [i.item_name, i.seq])).toEqual([
      ['kA_f90_d100_1.jpg', 1],
      ['kA_f90_d100_2.jpg', 2],
      ['kA_f90_d100_3.jpg', 3],
    ]);
  });

  it('retries do not change seq (item stays PROCESSING in the same worker)', async () => {
    const store = new MemStore();
    store.paused = true;
    store.add('kA_f90_d100_fail2.jpg', false);
    store.add('kA_f90_d100_b.jpg', false);
    await runAll(store, 1);
    expect(store.items.map((i) => [i.seq, i.status, i.attempts])).toEqual([
      [1, 'OK', 3],
      [2, 'OK', 1],
    ]);
  });

  it('DISPATCH_CONCURRENCY workers call the upstream in parallel', async () => {
    const store = new MemStore();
    for (let i = 1; i <= 16; i++) store.add(`kA_f90_d100_${i}.jpg`, false);
    let inFlight = 0;
    let peak = 0;
    const base = fakeUpstream().fetch;
    const slow: FetchFn = async (u, init) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 20));
      inFlight--;
      return base(u, init);
    };
    const d = makeDispatcher(store, slow, { concurrency: 8 });
    await d.start();
    await until(() => store.items.every((i) => FINAL.has(i.status)));
    await d.stop();
    expect(peak).toBe(8);
  });

  it('paused → nothing is picked; resume → items flow', async () => {
    const store = new MemStore();
    store.paused = true;
    store.add('kA_f90_d100.jpg', false);
    const d = makeDispatcher(store, fakeUpstream().fetch, { concurrency: 2 });
    await d.start();
    await new Promise((r) => setTimeout(r, 30));
    expect(store.items[0].status).toBe('QUEUED');
    store.paused = false;
    d.kick();
    await until(() => store.items[0].status === 'OK');
    await d.stop();
  });
});

// ---------------------------------------------------------------------------
// Stale PROCESSING scan (> 200 s · at start and every 30 s)
// ---------------------------------------------------------------------------

describe('stale PROCESSING scan', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('runs at start and then every 30 s with 200 s', async () => {
    const store = new MemStore();
    const spy = vi.spyOn(store, 'requeueStale');
    const d = makeDispatcher(store, fakeUpstream().fetch, { concurrency: 1, idlePollMs: 1000 });
    await d.start();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenLastCalledWith(200);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(spy).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(spy).toHaveBeenCalledTimes(4);
    const stopping = d.stop();
    await vi.advanceTimersByTimeAsync(1_000);
    await stopping;
  });

  it('a stuck PROCESSING item is requeued (seq and attempts kept) and finished by a worker', async () => {
    const store = new MemStore();
    store.add('kA_f90_d100.jpg', false, { status: 'PROCESSING', seq: 5, attempts: 1, picked_at: Date.now() - 201_000 });
    store.add('kA_f90_d100_fresh.jpg', false, { status: 'PROCESSING', seq: 6, attempts: 1, picked_at: Date.now() - 199_000 });
    const up = fakeUpstream();
    const d = makeDispatcher(store, up.fetch, { concurrency: 1 });
    await d.start();
    await vi.advanceTimersByTimeAsync(50);
    const [old, fresh] = store.items;
    expect([old.status, old.seq, old.attempts]).toEqual(['OK', 5, 2]);
    expect(up.seen[0].headers.get('x-attempt')).toBe('2');
    expect(fresh.status).toBe('PROCESSING');
    const stopping = d.stop();
    await vi.advanceTimersByTimeAsync(1_000);
    await stopping;
  });
});

// ---------------------------------------------------------------------------
// DESIGN 5.1 · image → long side IMAGE_SIZE · bicubic · JPEG q95 (same as ai/train/common.py)
// ---------------------------------------------------------------------------

const AI_TRAIN = path.resolve(__dirname, '../../ai/train');

function python(code: string, args: string[] = []): { ok: boolean; out: string } {
  const r = spawnSync('python3', ['-I', '-c', code, AI_TRAIN, ...args], { encoding: 'utf8' });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim() + (r.status === 0 ? '' : String(r.stderr ?? '')) };
}
const HAS_PY_COMMON = python('import sys; sys.path.insert(0, sys.argv[1]); import common').ok;
const HAS_PILLOW = HAS_PY_COMMON && python('import PIL').ok;

function dataUrlBytes(url: string): Buffer {
  const m = /^data:image\/jpeg;base64,(.+)$/.exec(url);
  if (!m) throw new Error(`not a JPEG data URL: ${url.slice(0, 40)}`);
  return Buffer.from(m[1], 'base64');
}

describe('image resize (DESIGN 5.1)', () => {
  let sharp: SharpFactory;
  let sharpMod: any;
  beforeAll(async () => {
    const s = await loadSharp();
    if (!s) throw new Error('sharp must be installed for these tests');
    sharp = s;
    sharpMod = s;
  });

  async function makeImage(width: number, height: number, format: 'jpeg' | 'png' = 'jpeg', channels: 3 | 4 = 3): Promise<Buffer> {
    const img = sharpMod({ create: { width, height, channels, background: { r: 200, g: 40, b: 90, alpha: 0.5 } } });
    return format === 'png' ? img.png().toBuffer() : img.jpeg({ quality: 90 }).toBuffer();
  }

  async function dims(buf: Uint8Array): Promise<[number, number, number | undefined, string | undefined]> {
    const m = (await sharp(buf).metadata()) as { width?: number; height?: number; channels?: number; format?: string };
    return [m.width ?? 0, m.height ?? 0, m.channels, m.format];
  }

  it('resizedDims: long side → size · short side rounded half-up · ≥ 1', () => {
    expect(resizedDims(60, 80, 384)).toEqual([288, 384]);
    expect(resizedDims(49, 80, 384)).toEqual([235, 384]);
    expect(resizedDims(80, 60, 384)).toEqual([384, 288]);
    expect(resizedDims(80, 49, 384)).toEqual([384, 235]);
    expect(resizedDims(384, 384, 384)).toEqual([384, 384]);
    expect(resizedDims(2400, 1800, 384)).toEqual([384, 288]); // larger images shrink
    expect(resizedDims(1, 1000, 384)).toEqual([1, 384]);
    expect(resizedDims(5, 8, 384)).toEqual([240, 384]);
    expect(() => resizedDims(0, 80, 384)).toThrow();
  });

  it('IMAGE_SIZE from env · default 384 (= DEFAULT_IMAGE_SIZE in ai/train/common.py)', () => {
    expect(DEFAULT_IMAGE_SIZE).toBe(384);
    expect(JPEG_QUALITY).toBe(95);
    expect(imageSizeFromEnv({})).toBe(384);
    expect(imageSizeFromEnv({ IMAGE_SIZE: '448' })).toBe(448);
    expect(imageSizeFromEnv({ IMAGE_SIZE: 'abc' })).toBe(384);
  });

  it.skipIf(!HAS_PY_COMMON)('same dims as resized_dims() in ai/train/common.py', () => {
    const cases: [number, number, number][] = [
      [60, 80, 384], [49, 80, 384], [80, 49, 384], [61, 80, 384], [49, 80, 448], [3, 1000, 384], [100, 100, 512], [17, 23, 256],
    ];
    const r = python(
      'import sys, json; sys.path.insert(0, sys.argv[1]); from common import resized_dims\n' +
        'print(json.dumps([list(resized_dims(*c)) for c in json.loads(sys.argv[2])]))',
      [JSON.stringify(cases)],
    );
    expect(r.ok, r.out).toBe(true);
    expect(JSON.parse(r.out)).toEqual(cases.map(([w, h, s]) => resizedDims(w, h, s)));
  });

  it.skipIf(!HAS_PILLOW)('sharp output vs Pillow prepare_image() on 60 × 80 and 49 × 80 images', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'b07-img-'));
    for (const [w, h] of [[60, 80], [49, 80]] as const) {
      const f = path.join(dir, `${w}x${h}.jpg`);
      await writeFile(f, await makeImage(w, h));
      const r = python(
        'import sys, json; sys.path.insert(0, sys.argv[1]); from common import prepare_image\n' +
          'im = prepare_image(sys.argv[2], int(sys.argv[3])); print(json.dumps([im.width, im.height]))',
        [f, String(DEFAULT_IMAGE_SIZE)],
      );
      expect(r.ok, r.out).toBe(true);
      const ts = await resizeForModel(await readFile(f), DEFAULT_IMAGE_SIZE, sharp);
      const [tw, th] = await dims(dataUrlBytes(ts.dataUrl));
      expect([tw, th]).toEqual(JSON.parse(r.out));
      expect([ts.width, ts.height]).toEqual([tw, th]);
    }
  });

  it('resizeForModel: JPEG data URL at the target size · PNG with alpha → 3-channel JPEG', async () => {
    const a = await resizeForModel(await makeImage(49, 80), 384, sharp);
    expect(a.dataUrl).toMatch(/^data:image\/jpeg;base64,/);
    expect(await dims(dataUrlBytes(a.dataUrl))).toEqual([235, 384, 3, 'jpeg']);

    const b = await resizeForModel(await makeImage(80, 60, 'png', 4), 384, sharp);
    expect(await dims(dataUrlBytes(b.dataUrl))).toEqual([384, 288, 3, 'jpeg']);

    const big = await resizeForModel(await makeImage(1200, 1600), 384, sharp);
    expect(await dims(dataUrlBytes(big.dataUrl))).toEqual([288, 384, 3, 'jpeg']);

    const same = await resizeForModel(await makeImage(288, 384), 384, sharp);
    expect(await dims(dataUrlBytes(same.dataUrl))).toEqual([288, 384, 3, 'jpeg']);
  });

  it('resizeForModel uses the cubic kernel, fit fill and JPEG quality 95', async () => {
    const calls: unknown[][] = [];
    const spy: SharpFactory = (input) => {
      const real = sharp(input);
      const wrap: any = {
        metadata: () => real.metadata(),
        removeAlpha: () => (calls.push(['removeAlpha']), wrap),
        resize: (w: number, h: number, o: unknown) => (calls.push(['resize', w, h, o]), wrap),
        jpeg: (o: unknown) => (calls.push(['jpeg', o]), wrap),
        toBuffer: async () => Buffer.from([0xff, 0xd8, 0xff]),
      };
      return wrap;
    };
    await resizeForModel(await makeImage(60, 80), 384, spy);
    expect(calls).toEqual([
      ['removeAlpha'],
      ['resize', 288, 384, { kernel: 'cubic', fit: 'fill' }],
      ['jpeg', { quality: 95 }],
    ]);
  });

  it('the dispatcher re-exports the lib/image.ts helpers (one implementation)', () => {
    expect(resizeForModel).toBe(imageLib.resizeForModel);
    expect(resizedDims).toBe(imageLib.resizedDims);
    expect(imageSizeFromEnv).toBe(imageLib.imageSizeFromEnv);
    expect(DEFAULT_IMAGE_SIZE).toBe(imageLib.DEFAULT_IMAGE_SIZE);
    expect(JPEG_QUALITY).toBe(imageLib.JPEG_QUALITY);
  });

  it('encodeImageBytes: default = lib/image.ts imageDataUrl (byte-identical) · IMAGE_SIZE from env', async () => {
    const src = await makeImage(49, 80);
    vi.stubEnv('IMAGE_SIZE', '448');
    try {
      const url = await encodeImageBytes(src);
      expect(url).toBe(await imageLib.imageDataUrl(src, 448));
      expect(await dims(dataUrlBytes(url))).toEqual([274, 448, 3, 'jpeg']);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(await encodeImageBytes(src, { size: 384 })).toBe(await imageLib.imageDataUrl(src, 384));
  });

  it('encodeImageBytes: passes bytes and size to the resize function', async () => {
    const resize = vi.fn(async (_b: Uint8Array, size: number) => `data:image/jpeg;base64,${size}`);
    const bytes = new Uint8Array([1, 2, 3]);
    expect(await encodeImageBytes(bytes, { size: 448, resize })).toBe('data:image/jpeg;base64,448');
    expect(resize).toHaveBeenCalledWith(bytes, 448);
  });

  it('encodeImageBytes: no sharp (SharpMissingError) → AI_MODE=mock sends the original (warn once) · gpu fails loudly', async () => {
    const orig = await makeImage(49, 80);
    const resize = async () => {
      throw new imageLib.SharpMissingError(new Error("Cannot find module 'sharp'"));
    };
    const warn = vi.fn();
    const a = await encodeImageBytes(orig, { resize, aiMode: 'mock', log: { warn } });
    await encodeImageBytes(orig, { resize, aiMode: 'mock', log: { warn } });
    expect(a).toBe(`data:image/jpeg;base64,${orig.toString('base64')}`);
    expect(warn.mock.calls.length).toBeLessThanOrEqual(1);
    await expect(encodeImageBytes(orig, { resize, aiMode: 'gpu' })).rejects.toThrow(/sharp is not installed/);
    // any other resize error is never hidden, even in mock mode
    const broken = async () => {
      throw new Error('Input buffer contains unsupported image format');
    };
    await expect(encodeImageBytes(orig, { resize: broken, aiMode: 'mock' })).rejects.toThrow(/unsupported image format/);
  });

  it('dispatcher with the default encoder sends the resized image read from file_path', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'b07-img-'));
    const file = path.join(dir, '01.jpg');
    await writeFile(file, await makeImage(60, 80));
    const store = new MemStore();
    store.add('kA_f90_d100.jpg', false, { file_path: file, width: 60, height: 80 });
    const up = fakeUpstream();
    const d = new Dispatcher(cfg(), { store, fetch: up.fetch, sleep: async () => {}, log: quietLog });
    expect(await d.processItem((await store.pickNext(MAX_URGENT_STREAK))!)).toBe('OK');
    expect(up.seen).toHaveLength(1);
    const url: string = up.seen[0].body.messages[1].content[0].image_url.url;
    expect(await dims(dataUrlBytes(url))).toEqual([288, 384, 3, 'jpeg']);
  });

  it('dispatcher with the default encoder: missing file → ERROR "image: …" and no call', async () => {
    const store = new MemStore();
    store.add('kA_f90_d100.jpg', false, { file_path: path.join(tmpdir(), 'b07-does-not-exist', '01.jpg') });
    const up = fakeUpstream();
    const d = new Dispatcher(cfg(), { store, fetch: up.fetch, sleep: async () => {}, log: quietLog });
    expect(await d.processItem((await store.pickNext(MAX_URGENT_STREAK))!)).toBe('ERROR');
    expect(up.seen).toHaveLength(0);
    expect(store.items[0].result?.error).toMatch(/^image: /);
  });
});


// ---------------------------------------------------------------------------
// Real HTTP: global fetch against a fake NGINX
// ---------------------------------------------------------------------------

describe('real fetch against a fake NGINX server', () => {
  let server: ReturnType<typeof createServer>;
  let base = '';
  const got: { headers: IncomingMessage['headers']; body: any }[] = [];

  beforeAll(async () => {
    server = createServer((req: IncomingMessage, res: ServerResponse) => {
      let data = '';
      req.on('data', (c) => (data += c));
      req.on('end', () => {
        const body = JSON.parse(data || '{}');
        got.push({ headers: req.headers, body });
        const name = decodeURIComponent(String(req.headers['x-item-name'] ?? ''));
        const send = () => {
          res.writeHead(200, { 'Content-Type': 'application/json', 'X-Request-Id': 'f00dfeed', 'X-Upstream': '127.0.0.1:9001, 127.0.0.1:9002' });
          res.end(JSON.stringify(mockCompletion(name)));
        };
        if (name.includes('slow')) setTimeout(send, 400);
        else send();
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it('reads X-Request-Id / X-Upstream from the response headers', async () => {
    const r = await callUpstream({
      fetch: (u, i) => fetch(u, i),
      url: `${base}/v1/chat/completions`,
      apiKey: 'mock-key',
      body: JSON.stringify(buildRequestBody('trained', 'SYS', IMG)),
      itemName: 'kF_f70_d30 รองเท้า.jpg',
      attempt: 2,
      now: () => performance.now(),
    });
    expect(r.error).toBeNull();
    expect(r.httpStatus).toBe(200);
    expect(r.requestId).toBe('f00dfeed');
    expect(r.upstreams).toEqual(['127.0.0.1:9001', '127.0.0.1:9002']);
    const last = got.at(-1)!;
    expect(last.headers['x-attempt']).toBe('2');
    expect(decodeURIComponent(String(last.headers['x-item-name']))).toBe('kF_f70_d30 รองเท้า.jpg');
    expect(last.headers.authorization).toBe('Bearer mock-key');
    expect(last.body.stream).toBe(false);
  });

  it('aborts a slow answer (shortened limit) with AbortController', async () => {
    const r = await callUpstream({
      fetch: (u, i) => fetch(u, i),
      url: `${base}/v1/chat/completions`,
      apiKey: 'mock-key',
      body: '{}',
      itemName: 'kA_f90_d100_slow.jpg',
      attempt: 1,
      now: () => performance.now(),
      abortMs: 101,
      limitMs: 100,
    });
    expect(r.error).toMatch(/timeout/);
    expect(r.httpStatus).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Test API guard (DESIGN 7 part 3)
// ---------------------------------------------------------------------------

describe('test API guard · ENABLE_TEST_API + X-Test-Key', () => {
  const env = { ENABLE_TEST_API: '1', TEST_KEY: 'hw-test-key' } as NodeJS.ProcessEnv;
  const req = (headers: Record<string, string> = {}, body?: string) =>
    new Request('http://web/api/test/dispatcher', { method: 'POST', headers, body });

  afterEach(() => vi.unstubAllEnvs());

  it('allowed with the right key', () => {
    expect(testApiDenied(req({ 'X-Test-Key': 'hw-test-key' }), env)).toBeNull();
  });

  it('403 without key or with a wrong key', () => {
    expect(testApiDenied(req(), env)?.status).toBe(403);
    expect(testApiDenied(req({ 'X-Test-Key': 'hw-test-kez' }), env)?.status).toBe(403);
    expect(testApiDenied(req({ 'X-Test-Key': 'x' }), env)?.status).toBe(403);
  });

  it('off unless ENABLE_TEST_API=1 (even with the key)', () => {
    expect(testApiDenied(req({ 'X-Test-Key': 'hw-test-key' }), { TEST_KEY: 'hw-test-key' } as NodeJS.ProcessEnv)?.status).toBe(404);
    expect(testApiDenied(req({ 'X-Test-Key': 'hw-test-key' }), { ENABLE_TEST_API: '0', TEST_KEY: 'hw-test-key' } as NodeJS.ProcessEnv)?.status).toBe(404);
  });

  it('empty TEST_KEY never matches', () => {
    expect(testApiDenied(req({ 'X-Test-Key': '' }), { ENABLE_TEST_API: '1', TEST_KEY: '' } as NodeJS.ProcessEnv)?.status).toBe(403);
  });

  it('route handlers refuse before touching the DB · bad body → 400', async () => {
    vi.stubEnv('ENABLE_TEST_API', '1');
    vi.stubEnv('TEST_KEY', 'hw-test-key');
    expect((await handleTestReset(new Request('http://web/api/test/reset', { method: 'POST' }))).status).toBe(403);
    expect((await handleTestDispatcher(req({}, '{"paused": true}'))).status).toBe(403);
    expect((await handleTestDispatcher(req({ 'X-Test-Key': 'hw-test-key' }, '{"paused": "yes"}'))).status).toBe(400);
    expect((await handleTestDispatcher(req({ 'X-Test-Key': 'hw-test-key' }, 'not json'))).status).toBe(400);
  });
});

// ---------------------------------------------------------------------------
// PostgreSQL (real pick_next · attempts · reset) · needs TEST_DATABASE_URL
// ---------------------------------------------------------------------------

const PG_URL = process.env.TEST_DATABASE_URL;

describe.skipIf(!PG_URL)('PostgreSQL integration (TEST_DATABASE_URL)', () => {
  let db: Pool;
  let userId = 0;
  let uploadDir = '';

  beforeAll(async () => {
    db = new Pool({ connectionString: PG_URL, max: 12 });
    const sql = await readFile(path.join(__dirname, '..', 'db', 'migrations', '001_init.sql'), 'utf8');
    await db.query(sql);
    await db.query(sql); // re-runnable
    const u = await db.query(
      `INSERT INTO users (username, password_hash, role, unit) VALUES ('b07-staff', 'x', 'submitter', 'U1')
       ON CONFLICT (username) DO UPDATE SET unit = 'U1' RETURNING id`,
    );
    userId = u.rows[0].id;
    uploadDir = await mkdtemp(path.join(tmpdir(), 'b07-uploads-'));
  });
  afterAll(async () => {
    await db?.end();
  });
  beforeEach(async () => {
    await resetAll(db, uploadDir);
  });

  async function batch(names: string[], urgent: boolean, withFiles = false): Promise<void> {
    const b = await db.query('INSERT INTO batches (user_id, urgent) VALUES ($1, $2) RETURNING id', [userId, urgent]);
    const dir = path.join(uploadDir, b.rows[0].id);
    if (withFiles) await mkdir(dir, { recursive: true });
    for (const [i, n] of names.entries()) {
      const fp = path.join(dir, `${String(i + 1).padStart(2, '0')}.jpg`);
      if (withFiles) await writeFile(fp, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
      await db.query(
        `INSERT INTO items (batch_id, unit, urgent, item_name, file_path, file_bytes, width, height)
         VALUES ($1, 'U1', $2, $3, $4, 4, 60, 80)`,
        [b.rows[0].id, urgent, n, fp],
      );
    }
  }

  async function runUntilDone(over: Partial<DispatcherConfig> = {}) {
    const up = fakeUpstream();
    const d = makeDispatcher(new PgStore(db), up.fetch, { idlePollMs: 5, ...over });
    await setPaused(false, db);
    await d.start();
    await until(async () => {
      const r = await db.query(`SELECT count(*)::int AS n FROM items WHERE status IN ('QUEUED','PROCESSING')`);
      return r.rows[0].n === 0;
    }, 15_000);
    await d.stop();
    return up;
  }

  it('TC-G4-1 · U U U U N U U U U N U U N N N N N N N N with 8 workers', async () => {
    await setPaused(true, db);
    await batch([...Array(10)].map((_, i) => `kA_f90_d100_n${String(i + 1).padStart(2, '0')}.jpg`), false);
    await batch([1, 2, 3, 4, 5].map((i) => `kA_f90_d100_ua${i}.jpg`), true);
    await batch([1, 2, 3, 4, 5].map((i) => `kA_f90_d100_ub${i}.jpg`), true);
    await runUntilDone();
    const { rows } = await db.query('SELECT item_name, urgent, seq::int AS seq, status FROM items ORDER BY seq');
    expect(pattern(rows)).toBe('U U U U N U U U U N U U N N N N N N N N');
    expect(rows.map((r) => r.seq)).toEqual([...Array(20)].map((_, i) => i + 1));
    expect(rows.filter((r) => r.urgent).map((r) => r.item_name)).toEqual([
      ...[1, 2, 3, 4, 5].map((i) => `kA_f90_d100_ua${i}.jpg`),
      ...[1, 2, 3, 4, 5].map((i) => `kA_f90_d100_ub${i}.jpg`),
    ]);
    expect(rows.filter((r) => !r.urgent).map((r) => r.item_name)).toEqual(
      [...Array(10)].map((_, i) => `kA_f90_d100_n${String(i + 1).padStart(2, '0')}.jpg`),
    );
    expect(new Set(rows.map((r) => r.status))).toEqual(new Set(['OK']));
  });

  it('TC-G4-2 · urgent only → seq 1–10', async () => {
    await setPaused(true, db);
    await batch([1, 2, 3, 4, 5].map((i) => `kA_f90_d100_ua${i}.jpg`), true);
    await batch([1, 2, 3, 4, 5].map((i) => `kA_f90_d100_ub${i}.jpg`), true);
    await runUntilDone();
    const { rows } = await db.query('SELECT urgent, seq::int AS seq FROM items ORDER BY recv_no');
    expect(rows.map((r) => r.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('TC-G4-3 · one batch of 3 normal → seq 1–3 in file order', async () => {
    await setPaused(true, db);
    await batch(['kA_f90_d100_1.jpg', 'kA_f90_d100_2.jpg', 'kA_f90_d100_3.jpg'], false);
    await runUntilDone();
    const { rows } = await db.query('SELECT item_name, seq::int AS seq FROM items ORDER BY recv_no');
    expect(rows.map((r) => [r.item_name, r.seq])).toEqual([
      ['kA_f90_d100_1.jpg', 1],
      ['kA_f90_d100_2.jpg', 2],
      ['kA_f90_d100_3.jpg', 3],
    ]);
  });

  it('TC-G5-1 · fail2 / poison / normal stored with attempts, upstream, request_id, raw', async () => {
    await batch(['kA_f90_d100_fail2.jpg', 'kA_f90_d100_poison.jpg', 'kA_f90_d100.jpg'], false);
    await runUntilDone();
    const { rows } = await db.query(
      `SELECT item_name, status, original_status, attempts, upstream, request_id, conf_pct, desc_len, category,
              description, raw, finished_at IS NOT NULL AS finished
         FROM items ORDER BY recv_no`,
    );
    expect(rows.map((r) => [r.item_name, r.status, r.original_status, r.attempts])).toEqual([
      ['kA_f90_d100_fail2.jpg', 'OK', 'OK', 3],
      ['kA_f90_d100_poison.jpg', 'ERROR', 'ERROR', 3],
      ['kA_f90_d100.jpg', 'OK', 'OK', 1],
    ]);
    const ok = rows[2];
    expect(ok).toMatchObject({ conf_pct: 90, desc_len: 100, category: 'Apparel', finished: true });
    expect(ok.request_id).toMatch(/^req-\d{4}$/);
    expect(ok.upstream).toMatch(/^172\.18\.0\.[56]:9000$/);
    expect(ok.raw.logprobs).toHaveLength(1);
    expect(ok.raw.completion_tokens).toBe(3);
    expect(ok.description).toHaveLength(100);
    const a = await db.query(
      `SELECT i.item_name, a.attempt_no, a.http_status, a.ok FROM attempts a JOIN items i ON i.id = a.item_id
        ORDER BY i.recv_no, a.attempt_no`,
    );
    expect(a.rows.map((r) => [r.item_name.replace('kA_f90_d100', ''), r.attempt_no, r.http_status, r.ok])).toEqual([
      ['_fail2.jpg', 1, 500, false],
      ['_fail2.jpg', 2, 500, false],
      ['_fail2.jpg', 3, 200, true],
      ['_poison.jpg', 1, 500, false],
      ['_poison.jpg', 2, 500, false],
      ['_poison.jpg', 3, 500, false],
      ['.jpg', 1, 200, true],
    ]);
  });

  it('X-Upstream "a, b" → attempts row a has http_status NULL (DESIGN 6.5)', async () => {
    await batch(['kA_f90_d100.jpg'], false);
    const up = fakeUpstream(() => ({
      status: 200,
      body: mockCompletion('kA_f90_d100'),
      headers: { 'X-Upstream': '172.18.0.6:9000, 172.18.0.5:9000', 'X-Request-Id': 'rid-1' },
    }));
    const d = makeDispatcher(new PgStore(db), up.fetch, { idlePollMs: 5, concurrency: 1 });
    await d.start();
    await until(async () => (await db.query(`SELECT status FROM items`)).rows[0].status === 'OK');
    await d.stop();
    const { rows } = await db.query('SELECT upstream, http_status, ok, request_id FROM attempts ORDER BY id');
    expect(rows).toEqual([
      { upstream: '172.18.0.6:9000', http_status: null, ok: false, request_id: 'rid-1' },
      { upstream: '172.18.0.5:9000', http_status: 200, ok: true, request_id: 'rid-1' },
    ]);
  });

  it('requeueStale: > 200 s → QUEUED (seq, attempts kept) · 199 s stays', async () => {
    await batch(['kA_f90_d100_old.jpg', 'kA_f90_d100_new.jpg'], false);
    await db.query(`UPDATE items SET status = 'PROCESSING', seq = recv_no, attempts = 2,
                     picked_at = now() - CASE WHEN item_name LIKE '%old%' THEN interval '201 s' ELSE interval '199 s' END`);
    expect(await new PgStore(db).requeueStale(STALE_AFTER_S)).toBe(1);
    const { rows } = await db.query('SELECT item_name, status, attempts, seq IS NOT NULL AS has_seq FROM items ORDER BY recv_no');
    expect(rows.map((r) => [r.status, r.attempts, r.has_seq])).toEqual([
      ['QUEUED', 2, true],
      ['PROCESSING', 2, true],
    ]);
  });

  it('pause blocks pick_next · resume lets it pick', async () => {
    await batch(['kA_f90_d100.jpg'], false);
    expect(await setPaused(true, db)).toMatchObject({ paused: true });
    expect(await new PgStore(db).pickNext(MAX_URGENT_STREAK)).toBeNull();
    expect(await setPaused(false, db)).toMatchObject({ paused: false });
    const it = await new PgStore(db).pickNext(MAX_URGENT_STREAK);
    expect(it).toMatchObject({ item_name: 'kA_f90_d100.jpg', urgent: false, attempts: 0, seq: 1, width: 60, height: 80 });
  });

  it('reset deletes items · attempts · overrides · batches · files · keeps users · seq restarts · paused=false · streak 0', async () => {
    await batch(['kA_f90_d100_1.jpg', 'kA_f90_d100_2.jpg'], true, true);
    await runUntilDone();
    const anyItem = (await db.query('SELECT id, file_path FROM items LIMIT 1')).rows[0];
    await db.query(
      `INSERT INTO overrides (item_id, reviewer_id, old_status, new_status, reason) VALUES ($1, $2, 'OK', 'WARN', 'reason long enough')`,
      [anyItem.id, userId],
    );
    await db.query('UPDATE dispatch_state SET paused = true, urgent_streak = 3');
    expect(await stat(anyItem.file_path)).toBeTruthy();
    const users = (await db.query('SELECT count(*)::int AS n FROM users')).rows[0].n;

    const r = await resetAll(db, uploadDir);
    expect(r).toMatchObject({ items: 2, batches: 1, overrides: 1, files: 2 });
    expect(r.attempts).toBeGreaterThanOrEqual(2);
    for (const t of ['items', 'attempts', 'overrides', 'batches']) {
      expect((await db.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n).toBe(0);
    }
    expect((await db.query('SELECT count(*)::int AS n FROM users')).rows[0].n).toBe(users);
    expect((await db.query('SELECT paused, urgent_streak FROM dispatch_state')).rows[0]).toEqual({ paused: false, urgent_streak: 0 });
    await expect(stat(anyItem.file_path)).rejects.toThrow();
    await expect(stat(path.dirname(anyItem.file_path))).rejects.toThrow();
    await expect(stat(uploadDir)).resolves.toBeTruthy();

    await batch(['kA_f90_d100.jpg'], false);
    expect((await new PgStore(db).pickNext(MAX_URGENT_STREAK))?.seq).toBe(1);
  });

  it('reset while an item is in flight → the late answer is dropped, no FK error', async () => {
    await batch(['kA_f90_d100.jpg'], false);
    const store = new PgStore(db);
    const item = (await store.pickNext(MAX_URGENT_STREAK))!;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const base = fakeUpstream().fetch;
    const d = makeDispatcher(store, async (u, i) => {
      await gate;
      return base(u, i);
    });
    const p = d.processItem(item);
    await new Promise((r) => setTimeout(r, 20));
    await resetAll(db, uploadDir);
    release();
    expect(await p).toBe('GONE');
    expect((await db.query('SELECT count(*)::int AS n FROM attempts')).rows[0].n).toBe(0);
  });
});
