// ShopSnap business rules: R1–R4 · G1–G3 · G4 (pick order) · G5 limits · G6 · G7 · G8 · G9 · G10.
// Every threshold used by the web app lives in this file only.

const MODE = process.env.BUG_MODE?.trim() === '1' ? 1 : 0;

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

// R1 · category confidence (conf_pct, integer 0–100)
export const R1_OK_MIN = 80 + MODE;
export const R1_WARN_MIN = 50;
// R2 · description length (code points after trim)
export const R2_MIN_LEN = 20;
export const R2_MAX_LEN = 200;
// R3 · category that needs a label check (case-insensitive, trimmed)
export const R3_CATEGORY = 'personal care';
// R4 · shortest image side in pixels
export const R4_MIN_SIDE = 50 + MODE;

// G1 · files per batch
export const MIN_BATCH = 1;
export const MAX_BATCH = 30;
// G2 · bytes per file (5 × 1024 × 1024)
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
// G3 · files per urgent batch
export const MAX_URGENT_BATCH = 5;
// G4 · consecutive urgent picks while normal items are waiting
export const MAX_URGENT_STREAK = 4;
// G5 · upstream calls per item
export const MAX_ATTEMPTS = 3;
export const UPSTREAM_TIMEOUT_MS = 60_000; // exactly 60.000 s still counts as success
export const UPSTREAM_ABORT_MS = UPSTREAM_TIMEOUT_MS + 1;
export const RETRY_BACKOFF_MS = 500; // wait = RETRY_BACKOFF_MS × attempt
// G6 · pending normal items (QUEUED + PROCESSING)
export const QUEUE_CAP = 200 - MODE;
export const RETRY_AFTER_BASE = 200;
export const RETRY_AFTER_STEP_ITEMS = 8;
export const RETRY_AFTER_STEP_S = 60;
export const RETRY_AFTER_MIN_S = 60;
// G8 · override reason (code points after trim)
export const OVERRIDE_REASON_MIN = 10;
// G10 · red when rounded ok_rate × 10 is below this
export const RED_BELOW_RATE10 = 750;
// answer.ts · desc_len is capped here
export const DESC_LEN_CAP = 2000;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type RuleStatus = 'OK' | 'WARN' | 'ALERT' | 'INVALID';
export type FinalStatus = RuleStatus | 'ERROR';
export type ItemStatus = 'QUEUED' | 'PROCESSING' | FinalStatus;

export const RULE_STATUSES: readonly RuleStatus[] = ['OK', 'WARN', 'ALERT', 'INVALID'];
export const OVERRIDE_STATUSES: readonly RuleStatus[] = RULE_STATUSES;

/** The parts of an answer (see answer.ts) that the rules look at. */
export interface RuleAnswer {
  category: string;
  conf_pct: number;
  desc_len: number;
}

export interface ImageSize {
  width: number;
  height: number;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Number of Unicode code points of s.trim(). */
export function codePointLength(s: string): number {
  return [...s.trim()].length;
}

// ---------------------------------------------------------------------------
// G7 · R1–R4
// ---------------------------------------------------------------------------

const RANK: Record<RuleStatus, number> = { OK: 0, WARN: 1, ALERT: 2, INVALID: 3 };

/** G7: most severe status (INVALID > ALERT > WARN > OK). Empty list → OK. */
export function worst(list: readonly RuleStatus[]): RuleStatus {
  let w: RuleStatus = 'OK';
  for (const s of list) if (RANK[s] > RANK[w]) w = s;
  return w;
}

export function statusOf(a: RuleAnswer, img: ImageSize): RuleStatus {
  const s: RuleStatus[] = [];
  if (Math.min(img.width, img.height) < R4_MIN_SIDE) s.push('INVALID'); // R4
  s.push(a.conf_pct >= R1_OK_MIN ? 'OK' : a.conf_pct >= R1_WARN_MIN ? 'WARN' : 'ALERT'); // R1
  if (a.desc_len < R2_MIN_LEN || a.desc_len > R2_MAX_LEN) s.push('WARN'); // R2
  if (a.category.trim().toLowerCase() === R3_CATEGORY) s.push('WARN'); // R3
  return worst(s); // G7
}

// ---------------------------------------------------------------------------
// G1 · G2 · G3 · batch validation
// ---------------------------------------------------------------------------

export type ImageKind = 'jpeg' | 'png';

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Detect JPEG / PNG from magic bytes. Anything else → null. */
export function sniffImageType(bytes: Uint8Array): ImageKind | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  if (bytes.length >= PNG_SIG.length && PNG_SIG.every((b, i) => bytes[i] === b)) return 'png';
  return null;
}

export interface BatchFile {
  name: string;
  /** Total file size in bytes. Defaults to bytes.length. */
  size?: number;
  /** File content (at least the first 8 bytes). */
  bytes: Uint8Array;
}

export type BatchCheck =
  | { ok: true; kinds: ImageKind[] }
  | { ok: false; rule: 'G1' | 'G2' | 'G3'; error: string };

/** G1 + G3 + G2. Any failure rejects the whole batch. */
export function validateBatch(files: readonly BatchFile[], urgent: boolean): BatchCheck {
  const n = files.length;
  if (n < MIN_BATCH || n > MAX_BATCH) {
    return { ok: false, rule: 'G1', error: `ส่งได้ชุดละ ${MIN_BATCH}–${MAX_BATCH} รูป (ชุดนี้มี ${n} รูป)` };
  }
  if (urgent && n > MAX_URGENT_BATCH) {
    return { ok: false, rule: 'G3', error: `ชุดด่วนส่งได้ไม่เกิน ${MAX_URGENT_BATCH} รูป (ชุดนี้มี ${n} รูป)` };
  }
  const kinds: ImageKind[] = [];
  for (const f of files) {
    const size = f.size ?? f.bytes.length;
    const kind = sniffImageType(f.bytes);
    if (!kind) {
      return { ok: false, rule: 'G2', error: `ไฟล์ ${f.name} ไม่ใช่ภาพ JPG หรือ PNG` };
    }
    if (size > MAX_FILE_BYTES) {
      return { ok: false, rule: 'G2', error: `ไฟล์ ${f.name} ใหญ่เกิน ${MAX_FILE_BYTES.toLocaleString('en-US')} ไบต์` };
    }
    kinds.push(kind);
  }
  return { ok: true, kinds };
}

// ---------------------------------------------------------------------------
// G4 · which group to pick next
// ---------------------------------------------------------------------------

/** urgentStreak = urgent items picked in a row so far. */
export function nextGroup(urgentStreak: number, hasUrgent: boolean, hasNormal: boolean): 'urgent' | 'normal' | null {
  if (hasUrgent && (urgentStreak < MAX_URGENT_STREAK || !hasNormal)) return 'urgent';
  if (hasNormal) return 'normal';
  return null;
}

// ---------------------------------------------------------------------------
// G6 · pending cap + Retry-After
// ---------------------------------------------------------------------------

/** pending = normal items QUEUED + PROCESSING; n = files in this batch. Urgent batches never exceed. */
export function exceedsPendingCap(pending: number, n: number, urgent = false): boolean {
  if (urgent) return false;
  return pending + n > QUEUE_CAP;
}

/** Retry-After seconds = max(60, ⌈(P + n − 200) ÷ 8⌉ × 60). */
export function retryAfter(pending: number, n: number): number {
  const over = Math.max(0, pending + n - RETRY_AFTER_BASE);
  const steps = Math.floor((over + RETRY_AFTER_STEP_ITEMS - 1) / RETRY_AFTER_STEP_ITEMS);
  return Math.max(RETRY_AFTER_MIN_S, steps * RETRY_AFTER_STEP_S);
}

export const QUEUE_FULL_ERROR = 'คิวงานปกติเต็ม กรุณาส่งใหม่ภายหลัง';

// ---------------------------------------------------------------------------
// G8 · override
// ---------------------------------------------------------------------------

export type OverrideCheck =
  | { ok: true; status: RuleStatus; reason: string }
  | { ok: false; error: string };

export function validateOverride(status: unknown, reason: unknown): OverrideCheck {
  if (typeof status !== 'string' || !(OVERRIDE_STATUSES as readonly string[]).includes(status)) {
    return { ok: false, error: `สถานะต้องเป็น ${OVERRIDE_STATUSES.join(' / ')}` };
  }
  const r = typeof reason === 'string' ? reason.trim() : '';
  if (codePointLength(r) < OVERRIDE_REASON_MIN) {
    return { ok: false, error: `เหตุผลต้องยาวอย่างน้อย ${OVERRIDE_REASON_MIN} ตัวอักษร` };
  }
  return { ok: true, status: status as RuleStatus, reason: r };
}

// ---------------------------------------------------------------------------
// G9 · G10 · daily ok_rate (integers only)
// ---------------------------------------------------------------------------

export interface StatusCounts {
  ok: number;
  warn: number;
  alert: number;
  invalid?: number;
  error?: number;
}

/** D = OK + WARN + ALERT (INVALID and ERROR are not counted). */
export function okRateDenominator(c: StatusCounts): number {
  return c.ok + c.warn + c.alert;
}

/** ok_rate × 10 rounded half up: ⌊(2000·OK + D) ÷ (2·D)⌋ · D = 0 → null. */
export function rate10(ok: number, d: number): number | null {
  if (d <= 0) return null;
  return Math.floor((2000 * ok + d) / (2 * d));
}

/** "66.7" · "70.0" · "NA" */
export function okRateText(ok: number, d: number): string {
  const r = rate10(ok, d);
  if (r === null) return 'NA';
  return `${Math.floor(r / 10)}.${r % 10}`;
}

/** G10: rounded ok_rate below 75.0 → red · NA is never red. */
export function isRed(ok: number, d: number): boolean {
  const r = rate10(ok, d);
  return r !== null && r < RED_BELOW_RATE10;
}

/** Value for data-alert. */
export function alertAttr(ok: number, d: number): 'red' | 'none' {
  return isRed(ok, d) ? 'red' : 'none';
}
