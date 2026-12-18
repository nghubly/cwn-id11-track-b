// lib/dispatcher.ts · Outbox dispatcher (DESIGN 3 · 5 · 6.3 · 6.4 · 6.5) + test API (DESIGN 7 part 3)
//
// • DISPATCH_CONCURRENCY workers, each loops on `SELECT * FROM pick_next(MAX_URGENT_STREAK)` (G4).
// • One item = up to MAX_ATTEMPTS calls inside the same worker (G5): the item stays PROCESSING,
//   so `seq` and the 4 : 1 order are not touched by retries.
// • Every call is one or more `attempts` rows; X-Upstream "a, b" → row for a with http_status NULL.
// • X-Request-Id / X-Upstream come from NGINX only. They are never generated here.
// • Success = HTTP 200 within 60 s and toAnswer(raw) ≠ null → status = statusOf(answer, image size).
// • PROCESSING rows picked more than 200 s ago go back to QUEUED (on start + every 30 s).
//
// Everything that touches the outside world (DB, fetch, clock, image, sleep) is injectable so
// tests/dispatcher.test.ts can drive the same code with a fake upstream.

import { readFileSync } from 'node:fs';
import { readFile, rmdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { pool as defaultPool } from './db';
import { parseLabel, rawFromCompletion, toAnswer, type Raw } from './answer';
import {
  MAX_ATTEMPTS,
  MAX_URGENT_STREAK,
  RETRY_BACKOFF_MS,
  UPSTREAM_ABORT_MS,
  UPSTREAM_TIMEOUT_MS,
  sniffImageType,
  statusOf,
  type FinalStatus,
} from './rules';
import {
  DEFAULT_IMAGE_SIZE,
  JPEG_QUALITY,
  SharpMissingError,
  imageDataUrl,
  imageSizeFromEnv,
  loadSharp as loadSharpFromImage,
  resizeForModel,
  resizedDims,
  type SharpFactory,
  type SharpPipeline,
} from './image';

// ---------------------------------------------------------------------------
// Operational settings (not business rules · those live in rules.ts)
// ---------------------------------------------------------------------------

/** PROCESSING older than this (seconds since picked_at) is requeued. */
export const STALE_AFTER_S = 200;
/** How often the stale scan runs after the first scan at start. */
export const STALE_SCAN_MS = 30_000;
/** Worker sleep when pick_next returns nothing (paused or queue empty). */
export const IDLE_POLL_MS = 200;
/** Worker sleep after an unexpected DB error. */
export const ERROR_BACKOFF_MS = 1_000;

export const USER_TEXT = 'Label this product.';
export const MAX_TOKENS = 160;

export const DEFAULT_SYSTEM_PROMPT = [
  'You label product photos for an online fashion shop.',
  'Look at the image and reply with exactly one JSON object and nothing else (no markdown, no code fence).',
  'The object must have exactly these 4 string fields:',
  '{"category": "...", "gender": "...", "colour": "...", "description": "..."}',
  '- category: the master category of the product, e.g. Apparel, Accessories, Footwear, Personal Care.',
  '- gender: one of Men, Women, Boys, Girls, Unisex.',
  '- colour: the main colour of the product, e.g. Black, White, Navy Blue.',
  '- description: one short English product name, 20 to 200 characters.',
].join('\n');

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

export interface DispatcherConfig {
  /** e.g. http://nginx:8080 (no trailing slash) · URL = baseUrl + /v1/chat/completions */
  baseUrl: string;
  apiKey: string;
  model: string;
  concurrency: number;
  maxStreak: number;
  systemPrompt: string;
  idlePollMs: number;
  staleAfterS: number;
  staleScanMs: number;
}

function positiveInt(v: string | undefined, fallback: number): number {
  const n = Number.parseInt(String(v ?? '').trim(), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** System prompt from PROMPT_FILE when it exists and is not empty, otherwise the default. */
export function loadSystemPrompt(file: string | undefined = process.env.PROMPT_FILE): string {
  const f = file?.trim();
  if (f) {
    try {
      const text = readFileSync(path.resolve(f), 'utf8').trim();
      if (text) return text;
      console.warn(`[dispatcher] PROMPT_FILE ${f} is empty · using the default system prompt`);
    } catch (e) {
      console.warn(`[dispatcher] cannot read PROMPT_FILE ${f} (${errText(e)}) · using the default system prompt`);
    }
  }
  return DEFAULT_SYSTEM_PROMPT;
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): DispatcherConfig {
  return {
    baseUrl: (env.AI_BASE_URL?.trim() || 'http://nginx:8080').replace(/\/+$/, ''),
    apiKey: env.AI_API_KEY ?? '',
    model: env.AI_MODEL?.trim() || 'trained',
    concurrency: positiveInt(env.DISPATCH_CONCURRENCY, 8),
    maxStreak: MAX_URGENT_STREAK,
    systemPrompt: loadSystemPrompt(env.PROMPT_FILE),
    idlePollMs: IDLE_POLL_MS,
    staleAfterS: STALE_AFTER_S,
    staleScanMs: STALE_SCAN_MS,
  };
}

// ---------------------------------------------------------------------------
// Request body (DESIGN 5.1)
// ---------------------------------------------------------------------------

export interface ChatBody {
  model: string;
  messages: [
    { role: 'system'; content: string },
    {
      role: 'user';
      content: [{ type: 'image_url'; image_url: { url: string } }, { type: 'text'; text: string }];
    },
  ];
  temperature: 0;
  max_tokens: number;
  logprobs: true;
  top_logprobs: 1;
  stream: false;
}

export function buildRequestBody(model: string, systemPrompt: string, imageDataUrl: string): ChatBody {
  return {
    model,
    messages: [
      { role: 'system', content: systemPrompt },
      {
        role: 'user',
        content: [
          { type: 'image_url', image_url: { url: imageDataUrl } },
          { type: 'text', text: USER_TEXT },
        ],
      },
    ],
    temperature: 0,
    max_tokens: MAX_TOKENS,
    logprobs: true,
    top_logprobs: 1,
    stream: false,
  };
}

// ---------------------------------------------------------------------------
// One HTTP call (DESIGN 5.1 · 5.3)
// ---------------------------------------------------------------------------

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

export interface UpstreamResult {
  /** HTTP status, or null when no HTTP response arrived (connect error · timeout before headers). */
  httpStatus: number | null;
  /** X-Upstream split into addresses, in the order NGINX tried them. Empty when the header is missing. */
  upstreams: string[];
  /** X-Request-Id as sent by NGINX, or null. */
  requestId: string | null;
  latencyMs: number;
  /** Parsed JSON body · only for HTTP 200 within the time limit. */
  json: unknown;
  /** null when the transport part succeeded (200 + JSON body within 60 s). */
  error: string | null;
}

/** NGINX $upstream_addr: "a, b" (next upstream) · "a : b" (internal redirect). */
export function splitUpstream(header: string | null | undefined): string[] {
  if (!header) return [];
  return header
    .split(/\s*,\s*|\s+:\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export interface CallOptions {
  fetch: FetchFn;
  url: string;
  apiKey: string;
  /** JSON string of the body (built once per item, reused for every attempt). */
  body: string;
  itemName: string;
  attempt: number;
  now: () => number;
  /** Abort after this many ms (60,001). */
  abortMs?: number;
  /** Fail when the whole answer took longer than this many ms (60,000). */
  limitMs?: number;
}

export async function callUpstream(o: CallOptions): Promise<UpstreamResult> {
  const abortMs = o.abortMs ?? UPSTREAM_ABORT_MS;
  const limitMs = o.limitMs ?? UPSTREAM_TIMEOUT_MS;
  const ctrl = new AbortController();
  const t0 = o.now();
  const timer = setTimeout(() => ctrl.abort(), abortMs);
  let res: Response | undefined;
  const out = (error: string | null, json: unknown = undefined): UpstreamResult => ({
    httpStatus: res ? res.status : null,
    upstreams: splitUpstream(res?.headers.get('x-upstream')),
    requestId: res?.headers.get('x-request-id')?.trim() || null,
    latencyMs: Math.max(0, Math.round(o.now() - t0)),
    json,
    error,
  });
  try {
    res = await o.fetch(o.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${o.apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-Item-Name': encodeURIComponent(o.itemName),
        'X-Attempt': String(o.attempt),
      },
      body: o.body,
      signal: ctrl.signal,
    });
    // The whole answer must arrive within the limit, so the body is read under the same timer.
    const text = await res.text();
    if (ctrl.signal.aborted || o.now() - t0 > limitMs) return out(`timeout: no complete answer within ${limitMs / 1000} s`);
    if (res.status !== 200) return out(`HTTP ${res.status}${snippet(text)}`);
    try {
      return out(null, JSON.parse(text));
    } catch {
      return out('response body is not JSON');
    }
  } catch (e) {
    if (ctrl.signal.aborted) return out(`timeout: no complete answer within ${limitMs / 1000} s`);
    return out(`connect: ${errText(e)}`);
  } finally {
    clearTimeout(timer);
  }
}

function snippet(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t ? ` · ${t.slice(0, 200)}` : '';
}

function errText(e: unknown): string {
  if (e instanceof Error) {
    const cause = (e as Error & { cause?: unknown }).cause;
    const c = cause instanceof Error ? ` (${cause.message})` : '';
    return `${e.message}${c}`;
  }
  return String(e);
}

// ---------------------------------------------------------------------------
// Persistence (pg in production · in-memory in unit tests)
// ---------------------------------------------------------------------------

export interface PickedItem {
  id: string;
  item_name: string;
  file_path: string;
  urgent: boolean;
  width: number | null;
  height: number | null;
  /** attempts already made (0 for a fresh item · >0 when requeued by the stale scan). */
  attempts: number;
  seq: number | null;
}

export interface AttemptRow {
  item_id: string;
  attempt_no: number;
  upstream: string | null;
  request_id: string | null;
  http_status: number | null;
  latency_ms: number | null;
  ok: boolean;
  error: string | null;
  started_at: Date;
}

export interface ItemResult {
  status: FinalStatus;
  category: string | null;
  gender: string | null;
  colour: string | null;
  conf_pct: number | null;
  desc_len: number | null;
  description: string | null;
  raw: Raw | null;
  upstream: string | null;
  request_id: string | null;
  error: string | null;
}

export interface DispatchStore {
  /** pick_next(maxStreak) · null when paused or nothing is queued. */
  pickNext(maxStreak: number): Promise<PickedItem | null>;
  /** items.attempts = n before the call · false when the item is gone or no longer PROCESSING. */
  setAttempts(itemId: string, n: number): Promise<boolean>;
  addAttempts(rows: AttemptRow[]): Promise<void>;
  /** Final status (status = original_status) · false when the item is gone or no longer PROCESSING. */
  finish(itemId: string, r: ItemResult): Promise<boolean>;
  /** PROCESSING with picked_at older than olderThanS → QUEUED (seq and attempts kept). */
  requeueStale(olderThanS: number): Promise<number>;
}

type Queryable = Pick<Pool, 'query'>;

const FK_VIOLATION = '23503';

export class PgStore implements DispatchStore {
  constructor(private readonly db: Queryable = defaultPool) {}

  async pickNext(maxStreak: number): Promise<PickedItem | null> {
    const { rows } = await this.db.query('SELECT * FROM pick_next($1)', [maxStreak]);
    const r = rows[0];
    if (!r) return null;
    return {
      id: String(r.id),
      item_name: String(r.item_name ?? ''),
      file_path: String(r.file_path ?? ''),
      urgent: Boolean(r.urgent),
      width: r.width === null || r.width === undefined ? null : Number(r.width),
      height: r.height === null || r.height === undefined ? null : Number(r.height),
      attempts: Number(r.attempts ?? 0),
      seq: r.seq === null || r.seq === undefined ? null : Number(r.seq),
    };
  }

  async setAttempts(itemId: string, n: number): Promise<boolean> {
    const r = await this.db.query(
      `UPDATE items SET attempts = $2 WHERE id = $1 AND status = 'PROCESSING'`,
      [itemId, n],
    );
    return (r.rowCount ?? 0) > 0;
  }

  async addAttempts(rows: AttemptRow[]): Promise<void> {
    if (rows.length === 0) return;
    const params: unknown[] = [];
    const values = rows.map((a) => {
      const b = params.length;
      params.push(a.item_id, a.attempt_no, a.upstream, a.request_id, a.http_status, a.latency_ms, a.ok, a.error, a.started_at);
      return `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8}, $${b + 9})`;
    });
    try {
      await this.db.query(
        `INSERT INTO attempts (item_id, attempt_no, upstream, request_id, http_status, latency_ms, ok, error, started_at)
         VALUES ${values.join(', ')}`,
        params,
      );
    } catch (e) {
      // The item was deleted by /api/test/reset while the call was in flight → nothing to record.
      if ((e as { code?: string }).code === FK_VIOLATION) return;
      throw e;
    }
  }

  async finish(itemId: string, r: ItemResult): Promise<boolean> {
    const res = await this.db.query(
      `UPDATE items
          SET status = $2, original_status = $2,
              category = $3, gender = $4, colour = $5, conf_pct = $6, desc_len = $7, description = $8,
              raw = $9::jsonb, upstream = $10, request_id = $11, error = $12, finished_at = now()
        WHERE id = $1 AND status = 'PROCESSING'`,
      [
        itemId, r.status,
        r.category, r.gender, r.colour, r.conf_pct, r.desc_len, r.description,
        r.raw === null ? null : JSON.stringify(r.raw), r.upstream, r.request_id, r.error,
      ],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async requeueStale(olderThanS: number): Promise<number> {
    const r = await this.db.query(
      `UPDATE items SET status = 'QUEUED'
        WHERE status = 'PROCESSING' AND picked_at < now() - make_interval(secs => $1)`,
      [olderThanS],
    );
    return r.rowCount ?? 0;
  }
}

// ---------------------------------------------------------------------------
// Image → data URL (DESIGN 5.1: long side → IMAGE_SIZE · keep aspect · bicubic · JPEG q95)
//
// The resize itself lives in lib/image.ts (imageDataUrl → resizeForModel), the same
// pre-processing as ai/train/common.py, run_eval.py and loadgen.py, so the served image matches
// what the LoRA was trained on. The dispatcher only reads the file and calls imageDataUrl().
// Only AI_MODE=mock may send the original bytes when sharp is missing (mock-ai ignores pixels);
// any other mode fails the item with "image: …" and nothing is sent upstream.
// ---------------------------------------------------------------------------

export type EncodeImage = (item: PickedItem) => Promise<string>;
/** Image bytes + long side → data URL (lib/image.ts imageDataUrl in production). */
export type ResizeFn = (bytes: Uint8Array, size: number) => Promise<string>;

// Re-exported so callers and tests that import them from the dispatcher keep working.
export { DEFAULT_IMAGE_SIZE, JPEG_QUALITY, imageSizeFromEnv, resizeForModel, resizedDims };
export type { SharpFactory, SharpPipeline };

/** sharp from lib/image.ts, or null when it is not installed. */
export function loadSharp(): Promise<SharpFactory | null> {
  return loadSharpFromImage().catch(() => null);
}

function bytesToDataUrl(bytes: Uint8Array): string {
  const m = sniffImageType(bytes) === 'png' ? 'image/png' : 'image/jpeg';
  return `data:${m};base64,${Buffer.from(bytes).toString('base64')}`;
}

let warnedMockOriginal = false;

export interface EncodeOptions {
  size?: number;
  aiMode?: string;
  /** Override for tests · default = lib/image.ts imageDataUrl. */
  resize?: ResizeFn;
  log?: Pick<Console, 'warn'>;
}

/** Image bytes → the data URL sent in the request (DESIGN 5.1) · resized by lib/image.ts. */
export async function encodeImageBytes(bytes: Uint8Array, o: EncodeOptions = {}): Promise<string> {
  const size = o.size ?? imageSizeFromEnv();
  const resize = o.resize ?? imageDataUrl;
  try {
    return await resize(bytes, size);
  } catch (e) {
    if (e instanceof SharpMissingError && (o.aiMode ?? process.env.AI_MODE) === 'mock') {
      if (!warnedMockOriginal) {
        warnedMockOriginal = true;
        (o.log ?? console).warn('[dispatcher] sharp is not installed · AI_MODE=mock so the original image is sent (mock-ai ignores pixels)');
      }
      return bytesToDataUrl(bytes);
    }
    throw e;
  }
}

export async function encodeImageFromFile(item: PickedItem): Promise<string> {
  return encodeImageBytes(await readFile(item.file_path));
}

// ---------------------------------------------------------------------------
// Dispatcher
// ---------------------------------------------------------------------------

export interface DispatcherDeps {
  store: DispatchStore;
  fetch: FetchFn;
  encodeImage: EncodeImage;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  log: Pick<Console, 'info' | 'warn' | 'error'>;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** X-Upstream "a, b" → row for a (http_status NULL, ok false) + row for b (the real answer). */
export function attemptRows(itemId: string, attemptNo: number, startedAt: Date, r: UpstreamResult, ok: boolean): AttemptRow[] {
  const base = { item_id: itemId, attempt_no: attemptNo, request_id: r.requestId, started_at: startedAt };
  const ups = r.upstreams;
  if (ups.length === 0) {
    return [{ ...base, upstream: null, http_status: r.httpStatus, latency_ms: r.latencyMs, ok, error: ok ? null : r.error }];
  }
  const rows: AttemptRow[] = ups.slice(0, -1).map((u) => ({
    ...base,
    upstream: u,
    http_status: null,
    latency_ms: null,
    ok: false,
    error: 'no response · NGINX tried the next upstream',
  }));
  rows.push({
    ...base,
    upstream: ups[ups.length - 1],
    http_status: r.httpStatus,
    latency_ms: r.latencyMs,
    ok,
    error: ok ? null : r.error,
  });
  return rows;
}

function errorResult(error: string, last: UpstreamResult | null, raw: Raw | null): ItemResult {
  return {
    status: 'ERROR',
    category: null, gender: null, colour: null, conf_pct: null, desc_len: null, description: null,
    raw,
    upstream: last?.upstreams.at(-1) ?? null,
    request_id: last?.requestId ?? null,
    error,
  };
}

export type ItemOutcome = FinalStatus | 'GONE';

export class Dispatcher {
  readonly cfg: DispatcherConfig;
  private readonly d: DispatcherDeps;
  private running = false;
  private workers: Promise<void>[] = [];
  private scanTimer: ReturnType<typeof setInterval> | null = null;
  private wakers = new Set<() => void>();

  constructor(cfg: DispatcherConfig, deps: Partial<DispatcherDeps> = {}) {
    this.cfg = cfg;
    this.d = {
      store: deps.store ?? new PgStore(),
      fetch: deps.fetch ?? ((url, init) => fetch(url, init)),
      encodeImage: deps.encodeImage ?? encodeImageFromFile,
      sleep: deps.sleep ?? realSleep,
      now: deps.now ?? (() => performance.now()),
      log: deps.log ?? console,
    };
  }

  get url(): string {
    return `${this.cfg.baseUrl}/v1/chat/completions`;
  }

  get isRunning(): boolean {
    return this.running;
  }

  /** Stale scan once, then start the workers and the 30 s scan timer. */
  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    await this.scanStale();
    this.scanTimer = setInterval(() => void this.scanStale(), this.cfg.staleScanMs);
    (this.scanTimer as { unref?: () => void }).unref?.();
    for (let i = 0; i < this.cfg.concurrency; i++) this.workers.push(this.workerLoop(i));
    this.d.log.info(
      `[dispatcher] ${this.cfg.concurrency} workers · ${this.url} · model=${this.cfg.model} · max_streak=${this.cfg.maxStreak}`,
    );
  }

  /** Stop picking; resolves when every worker has finished its current item. */
  async stop(): Promise<void> {
    this.running = false;
    if (this.scanTimer) clearInterval(this.scanTimer);
    this.scanTimer = null;
    for (const w of this.wakers) w();
    await Promise.all(this.workers);
    this.workers = [];
  }

  /** Wake idle workers now (e.g. right after a batch is stored or the dispatcher is resumed). */
  kick(): void {
    for (const w of this.wakers) w();
  }

  async scanStale(): Promise<number> {
    try {
      const n = await this.d.store.requeueStale(this.cfg.staleAfterS);
      if (n > 0) {
        this.d.log.warn(`[dispatcher] requeued ${n} PROCESSING item(s) picked more than ${this.cfg.staleAfterS} s ago`);
        this.kick();
      }
      return n;
    } catch (e) {
      this.d.log.error(`[dispatcher] stale scan failed: ${errText(e)}`);
      return 0;
    }
  }

  private idle(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(t);
        this.wakers.delete(done);
        resolve();
      };
      const t = setTimeout(done, ms);
      this.wakers.add(done);
    });
  }

  private async workerLoop(i: number): Promise<void> {
    while (this.running) {
      let item: PickedItem | null;
      try {
        item = await this.d.store.pickNext(this.cfg.maxStreak);
      } catch (e) {
        this.d.log.error(`[dispatcher] worker ${i}: pick_next failed: ${errText(e)}`);
        await this.idle(ERROR_BACKOFF_MS);
        continue;
      }
      if (!item) {
        await this.idle(this.cfg.idlePollMs);
        continue;
      }
      try {
        await this.processItem(item);
      } catch (e) {
        // Left PROCESSING → the stale scan puts it back after STALE_AFTER_S.
        this.d.log.error(`[dispatcher] worker ${i}: item ${item.id} failed unexpectedly: ${errText(e)}`);
        await this.idle(ERROR_BACKOFF_MS);
      }
    }
  }

  /** G5: up to MAX_ATTEMPTS calls in this worker, then the final status. */
  async processItem(item: PickedItem): Promise<ItemOutcome> {
    const { store } = this.d;
    let imageUrl: string;
    try {
      imageUrl = await this.d.encodeImage(item);
    } catch (e) {
      // No call was made: the image itself cannot be sent, retrying would not help.
      const msg = `image: ${errText(e)}`;
      this.d.log.error(`[dispatcher] ${item.item_name}: ${msg}`);
      return (await store.finish(item.id, errorResult(msg, null, null))) ? 'ERROR' : 'GONE';
    }
    const body = JSON.stringify(buildRequestBody(this.cfg.model, this.cfg.systemPrompt, imageUrl));

    let last: UpstreamResult | null = null;
    let lastRaw: Raw | null = null;
    let lastError = 'no attempt left';
    for (let attempt = Math.max(0, item.attempts) + 1; attempt <= MAX_ATTEMPTS; attempt++) {
      if (!(await store.setAttempts(item.id, attempt))) return 'GONE';
      const startedAt = new Date();
      const r = await callUpstream({
        fetch: this.d.fetch,
        url: this.url,
        apiKey: this.cfg.apiKey,
        body,
        itemName: item.item_name,
        attempt,
        now: this.d.now,
      });
      let raw: Raw | null = null;
      let answer: ReturnType<typeof toAnswer> = null;
      if (r.error === null) {
        raw = rawFromCompletion(r.json);
        answer = toAnswer(raw);
        if (!answer) r.error = 'content is not the 4-field JSON answer (DESIGN 5.2)';
      }
      const ok = answer !== null;
      await store.addAttempts(attemptRows(item.id, attempt, startedAt, r, ok));
      last = r;
      lastRaw = raw;

      if (answer && raw) {
        const label = parseLabel(raw.text);
        const status = statusOf(answer, {
          // width/height are always stored by POST /api/batches; unknown → R4 cannot be judged
          width: item.width ?? Number.MAX_SAFE_INTEGER,
          height: item.height ?? Number.MAX_SAFE_INTEGER,
        });
        const saved = await store.finish(item.id, {
          status,
          category: answer.category,
          gender: answer.gender,
          colour: answer.colour,
          conf_pct: answer.conf_pct,
          desc_len: answer.desc_len,
          description: label?.description ?? null,
          raw,
          upstream: r.upstreams.at(-1) ?? null,
          request_id: r.requestId,
          error: null,
        });
        return saved ? status : 'GONE';
      }

      lastError = `attempt ${attempt}: ${r.error ?? 'failed'}`;
      if (attempt < MAX_ATTEMPTS) await this.d.sleep(RETRY_BACKOFF_MS * attempt);
    }
    const saved = await store.finish(item.id, errorResult(lastError, last, lastRaw));
    if (saved) this.d.log.warn(`[dispatcher] ${item.item_name} → ERROR (${lastError})`);
    return saved ? 'ERROR' : 'GONE';
  }
}

// ---------------------------------------------------------------------------
// One dispatcher per process (started from instrumentation.ts)
// ---------------------------------------------------------------------------

const g = globalThis as unknown as { __shopsnapDispatcher?: Dispatcher };

export function getDispatcher(): Dispatcher | undefined {
  return g.__shopsnapDispatcher;
}

/** Idempotent: the second call in the same process returns the running instance. */
export function startDispatcher(cfg: DispatcherConfig = configFromEnv(), deps: Partial<DispatcherDeps> = {}): Dispatcher {
  if (g.__shopsnapDispatcher) return g.__shopsnapDispatcher;
  const d = new Dispatcher(cfg, deps);
  g.__shopsnapDispatcher = d;
  d.start().catch((e) => console.error(`[dispatcher] start failed: ${errText(e)}`));
  if (!deps.encodeImage) void logImageMode();
  return d;
}

/** One start-up line saying how images will be resized (a missing sharp is visible before the first item). */
export async function logImageMode(env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const size = imageSizeFromEnv(env);
  const ok = (await loadSharp()) !== null;
  const msg = ok
    ? `[dispatcher] images: lib/image.ts imageDataUrl() · long side → ${size} · bicubic · JPEG q${JPEG_QUALITY}`
    : env.AI_MODE === 'mock'
      ? '[dispatcher] images: sharp is not installed · AI_MODE=mock sends original images'
      : '[dispatcher] images: sharp is not installed · every item will fail with "image: …" (DESIGN 5.1)';
  if (ok) console.info(msg);
  else console.error(msg);
  return msg;
}

export async function stopDispatcher(): Promise<void> {
  const d = g.__shopsnapDispatcher;
  g.__shopsnapDispatcher = undefined;
  await d?.stop();
}

// ---------------------------------------------------------------------------
// Test API (DESIGN 7 part 3) · used by app/api/test/{reset,dispatcher}/route.ts
// ---------------------------------------------------------------------------

function json(status: number, body: unknown): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

function sameKey(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** null = allowed · otherwise the response to send (404 when the test API is off · 403 without the key). */
export function testApiDenied(req: Request, env: NodeJS.ProcessEnv = process.env): Response | null {
  if (env.ENABLE_TEST_API?.trim() !== '1') return json(404, { error: 'not found' });
  const want = env.TEST_KEY ?? '';
  const got = req.headers.get('x-test-key') ?? '';
  if (!want || !sameKey(got, want)) return json(403, { error: 'forbidden' });
  return null;
}

async function inTx<T>(db: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await db.connect();
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

export interface ResetResult {
  items: number;
  attempts: number;
  overrides: number;
  batches: number;
  files: number;
}

/**
 * Delete items · attempts · overrides · batches and their image files · keep users ·
 * paused = false · urgent_streak = 0. seq restarts at 1 because it is MAX(seq) + 1 over items.
 */
export async function resetAll(
  db: Pool = defaultPool,
  uploadDir: string = process.env.UPLOAD_DIR || '/data/uploads',
): Promise<ResetResult> {
  const { counts, files } = await inTx(db, async (c) => {
    // Same lock as pick_next() and POST /api/batches → no pick or insert runs half-way through.
    await c.query('SELECT 1 FROM dispatch_state WHERE id = 1 FOR UPDATE');
    const fp = await c.query<{ file_path: string }>('SELECT file_path FROM items');
    const overrides = (await c.query('DELETE FROM overrides')).rowCount ?? 0;
    const attempts = (await c.query('DELETE FROM attempts')).rowCount ?? 0;
    const items = (await c.query('DELETE FROM items')).rowCount ?? 0;
    const batches = (await c.query('DELETE FROM batches')).rowCount ?? 0;
    await c.query('UPDATE dispatch_state SET paused = false, urgent_streak = 0 WHERE id = 1');
    return { counts: { items, attempts, overrides, batches }, files: fp.rows.map((r) => r.file_path) };
  });

  // Files go after COMMIT, and only inside the uploads directory.
  const root = path.resolve(uploadDir);
  const dirs = new Set<string>();
  let removed = 0;
  for (const f of files) {
    if (!f) continue;
    const abs = path.resolve(f);
    if (!abs.startsWith(root + path.sep)) continue;
    try {
      await unlink(abs);
      removed++;
    } catch {
      /* already gone */
    }
    for (let dir = path.dirname(abs); dir.startsWith(root + path.sep); dir = path.dirname(dir)) dirs.add(dir);
  }
  // Deepest first · rmdir only removes empty directories (a batch being uploaded right now stays).
  for (const dir of [...dirs].sort((a, b) => b.length - a.length)) await rmdir(dir).catch(() => {});

  getDispatcher()?.kick();
  return { ...counts, files: removed };
}

export async function setPaused(paused: boolean, db: Queryable = defaultPool): Promise<{ paused: boolean; urgent_streak: number }> {
  const { rows } = await db.query<{ paused: boolean; urgent_streak: number }>(
    'UPDATE dispatch_state SET paused = $1 WHERE id = 1 RETURNING paused, urgent_streak',
    [paused],
  );
  if (!paused) getDispatcher()?.kick();
  return rows[0] ?? { paused, urgent_streak: 0 };
}

/** POST /api/test/reset */
export async function handleTestReset(req: Request): Promise<Response> {
  const denied = testApiDenied(req);
  if (denied) return denied;
  try {
    const deleted = await resetAll();
    return json(200, { ok: true, deleted, paused: false, urgent_streak: 0 });
  } catch (e) {
    console.error(`[test-api] reset failed: ${errText(e)}`);
    return json(500, { error: 'reset failed' });
  }
}

/** POST /api/test/dispatcher {"paused": true|false} */
export async function handleTestDispatcher(req: Request): Promise<Response> {
  const denied = testApiDenied(req);
  if (denied) return denied;
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json(400, { error: 'body must be JSON {"paused": true|false}' });
  }
  const paused = (body as { paused?: unknown } | null)?.paused;
  if (typeof paused !== 'boolean') return json(400, { error: 'body must be JSON {"paused": true|false}' });
  try {
    const st = await setPaused(paused);
    return json(200, { ok: true, ...st });
  } catch (e) {
    console.error(`[test-api] dispatcher failed: ${errText(e)}`);
    return json(500, { error: 'cannot change dispatcher state' });
  }
}
