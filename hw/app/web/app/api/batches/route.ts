// POST /api/batches · submit a batch (FR-02 · DESIGN §3 step 1–2 · §6.1 · §6.2)
//
// Order of checks (any failure rejects the whole batch, nothing is stored):
//   1. session + role (G12): submitter only · 401 / 403
//   2. G1 count · G3 urgent cap · G2 magic bytes + byte cap  → validateBatch() from lib/rules.ts
//   3. width × height from the real file header (JPEG SOF · PNG IHDR) for R4 → unreadable = 400
//   4. files written to the uploads volume (outside the lock, removed again on any rejection)
//   5. ONE transaction: lock dispatch_state FOR UPDATE → G6 pending count (normal batches only)
//      → 429 + Retry-After, or INSERT batches + items in file order (recv_no) → COMMIT → 201
//
// Every threshold comes from lib/rules.ts (validateBatch · exceedsPendingCap · retryAfter).
import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isAuthError, requireRole } from '@/lib/auth';
import { withTx } from '@/lib/db';
import {
  QUEUE_FULL_ERROR,
  exceedsPendingCap,
  retryAfter,
  validateBatch,
  type BatchFile,
  type ImageKind,
} from '@/lib/rules';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Volume mounted at /data/uploads in the web container (override with UPLOAD_DIR for local dev). */
const UPLOAD_DIR = process.env.UPLOAD_DIR || '/data/uploads';

type Dims = { width: number; height: number };

class QueueFull extends Error {
  constructor(readonly retryAfterS: number) {
    super(QUEUE_FULL_ERROR);
  }
}

function reject(status: number, error: string, rule?: string, headers?: Record<string, string>) {
  return Response.json(rule ? { error, rule } : { error }, { status, headers });
}

// ---------------------------------------------------------------------------
// R4 · width × height straight from the file header (no decoding, no EXIF rotation)
// ---------------------------------------------------------------------------

/** PNG: IHDR is always the first chunk · width @16 · height @20 (big-endian uint32). */
function pngSize(b: Uint8Array): Dims | null {
  if (b.length < 24) return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const isIHDR = b[12] === 0x49 && b[13] === 0x48 && b[14] === 0x44 && b[15] === 0x52;
  if (!isIHDR) return null;
  const width = v.getUint32(16);
  const height = v.getUint32(20);
  return width > 0 && height > 0 ? { width, height } : null;
}

/** JPEG: walk the marker segments until a Start-Of-Frame (SOF0–SOF15 except DHT/JPG/DAC). */
function jpegSize(b: Uint8Array): Dims | null {
  let i = 2; // after SOI (FFD8)
  while (i + 3 < b.length) {
    if (b[i] !== 0xff) return null; // lost sync → corrupt
    let marker = b[i + 1];
    while (marker === 0xff && i + 2 < b.length) { i++; marker = b[i + 1]; } // fill bytes
    i += 2;
    // stand-alone markers without a length field
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9 || marker === 0xda) return null; // EOI / SOS before any SOF
    if (i + 1 >= b.length) return null;
    const len = (b[i] << 8) | b[i + 1];
    if (len < 2) return null;
    const isSOF = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSOF) {
      if (i + 6 >= b.length) return null;
      const height = (b[i + 3] << 8) | b[i + 4];
      const width = (b[i + 5] << 8) | b[i + 6];
      return width > 0 && height > 0 ? { width, height } : null;
    }
    i += len;
  }
  return null;
}

function imageSize(kind: ImageKind, bytes: Uint8Array): Dims | null {
  return kind === 'png' ? pngSize(bytes) : jpegSize(bytes);
}

// ---------------------------------------------------------------------------
// Request helpers
// ---------------------------------------------------------------------------

function isUploadedFile(v: FormDataEntryValue): v is File {
  return typeof v !== 'string';
}

/** "true" · "on" (checkbox) · "1" · "yes" → urgent. */
function parseUrgent(v: FormDataEntryValue | null): boolean {
  return typeof v === 'string' && ['true', 'on', '1', 'yes'].includes(v.trim().toLowerCase());
}

/** Keep the browser's file name as data-item, minus any directory part. */
function displayName(name: string, index: number): string {
  const base = name.split(/[\\/]/).pop()?.trim() ?? '';
  return base || `file_${index + 1}`;
}

// ---------------------------------------------------------------------------
// POST
// ---------------------------------------------------------------------------

export async function POST(request: Request): Promise<Response> {
  // G12 · requireRole() is hierarchical (admin ≥ reviewer ≥ submitter), but only submitters may send.
  const user = await requireRole();
  if (isAuthError(user)) return user;
  if (user.role !== 'submitter') return reject(403, 'Forbidden');
  if (!user.unit) return reject(403, 'บัญชีนี้ไม่ได้สังกัดร้านค้า จึงส่งงานไม่ได้');

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return reject(400, 'คำขอต้องเป็น multipart/form-data ที่มี files[] และ urgent');
  }

  const uploads = [...form.getAll('files[]'), ...form.getAll('files')].filter(isUploadedFile);
  const urgent = parseUrgent(form.get('urgent'));

  // G1 · G3 · G2 (lib/rules.ts decides the limits and the order of these checks)
  const files: (BatchFile & { bytes: Uint8Array; size: number })[] = [];
  for (const [i, f] of uploads.entries()) {
    files.push({ name: displayName(f.name, i), size: f.size, bytes: new Uint8Array(await f.arrayBuffer()) });
  }
  const check = validateBatch(files, urgent);
  if (!check.ok) return reject(400, check.error, check.rule);

  // R4 input · real width × height from the header
  const dims: Dims[] = [];
  for (const [i, f] of files.entries()) {
    const d = imageSize(check.kinds[i], f.bytes);
    if (!d) return reject(400, `ไฟล์ ${f.name} เสีย อ่านขนาดภาพไม่ได้`, 'G2');
    dims.push(d);
  }

  // Write files before taking the dispatch_state lock so the lock stays short.
  const batchId = randomUUID();
  const batchDir = path.join(UPLOAD_DIR, batchId);
  const paths = files.map((_, i) =>
    path.join(batchDir, `${String(i + 1).padStart(2, '0')}.${check.kinds[i] === 'png' ? 'png' : 'jpg'}`));
  try {
    await mkdir(batchDir, { recursive: true });
    await Promise.all(files.map((f, i) => writeFile(paths[i], f.bytes)));
  } catch (e) {
    await rm(batchDir, { recursive: true, force: true }).catch(() => {});
    console.error('[batches] cannot store upload', e);
    return reject(500, 'บันทึกไฟล์ไม่สำเร็จ กรุณาลองใหม่');
  }

  const n = files.length;
  try {
    const itemIds = await withTx(async (c) => {
      // Same row lock as pick_next() → no two submitters count P at the same time (NFR-06).
      await c.query('SELECT 1 FROM dispatch_state WHERE id = 1 FOR UPDATE');

      if (!urgent) {
        // G6 · P = normal items QUEUED + PROCESSING across the whole system
        const { rows } = await c.query<{ p: number }>(
          `SELECT count(*)::int AS p FROM items
            WHERE NOT urgent AND status IN ('QUEUED','PROCESSING')`,
        );
        const p = rows[0]?.p ?? 0;
        if (exceedsPendingCap(p, n, urgent)) throw new QueueFull(retryAfter(p, n));
      }

      await c.query('INSERT INTO batches (id, user_id, urgent) VALUES ($1, $2, $3)', [batchId, user.id, urgent]);

      // One INSERT per file, in file order → recv_no follows the order inside the batch (G4 · TC-G4-3).
      const ids: string[] = [];
      for (const [i, f] of files.entries()) {
        const { rows } = await c.query<{ id: string }>(
          `INSERT INTO items (batch_id, unit, urgent, item_name, file_path, file_bytes, width, height, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'QUEUED')
           RETURNING id`,
          [batchId, user.unit, urgent, f.name, paths[i], f.size, dims[i].width, dims[i].height],
        );
        ids.push(rows[0].id);
      }
      return ids;
    });

    return Response.json(
      { batch_id: batchId, urgent, count: n, item_ids: itemIds },
      { status: 201, headers: { Location: `/results?batch=${batchId}` } },
    );
  } catch (e) {
    await rm(batchDir, { recursive: true, force: true }).catch(() => {});
    if (e instanceof QueueFull) {
      return reject(429, e.message, 'G6', { 'Retry-After': String(e.retryAfterS) });
    }
    console.error('[batches] insert failed', e);
    return reject(500, 'บันทึกชุดไม่สำเร็จ กรุณาลองใหม่');
  }
}
