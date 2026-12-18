// lib/image.ts · image helpers shared by the web side (DESIGN 5.1 · tree in DESIGN 9: "อ่านขนาด · ขยายเป็น image_size")
//
//   readImageDims(bytes)        → real width × height from the file header (JPEG SOF · PNG IHDR) for R4
//   resizedDims(w, h, size)     → target size: long side = size, keep aspect, short side rounded half-up
//   resizeForModel(bytes, size) → sharp: drop alpha · cubic (= Pillow BICUBIC) · JPEG q95 → data URL
//   imageDataUrl(bytes, size)   → just the data URL (what lib/dispatcher.ts puts in image_url.url)
//
// Same pre-processing as ai/train/common.py (resized_dims · resize_long_side · encode_jpeg),
// ai/eval/run_eval.py and ai/loadgen/loadgen.py (Pillow), so the served image matches training.
// IMAGE_SIZE comes from env; the default 384 equals DEFAULT_IMAGE_SIZE in ai/train/common.py.
//
// Server only (sharp is a native module). Nothing here reads files: callers pass bytes.

/** Default long side · same as DEFAULT_IMAGE_SIZE in ai/train/common.py (train-config.json image_size). */
export const DEFAULT_IMAGE_SIZE = 384;
export const JPEG_QUALITY = 95;

export function imageSizeFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number.parseInt(env.IMAGE_SIZE ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_IMAGE_SIZE;
}

// ---------------------------------------------------------------------------
// R4 · width × height from the header (no decoding · EXIF orientation ignored, like Pillow's .size)
// ---------------------------------------------------------------------------

export interface Dims {
  width: number;
  height: number;
}

function pngDims(b: Uint8Array): Dims | null {
  // signature (8) · IHDR length (4) · "IHDR" (4) · width @16 · height @20, big-endian uint32
  if (b.length < 24 || b[12] !== 0x49 || b[13] !== 0x48 || b[14] !== 0x44 || b[15] !== 0x52) return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const width = v.getUint32(16);
  const height = v.getUint32(20);
  return width > 0 && height > 0 ? { width, height } : null;
}

function jpegDims(b: Uint8Array): Dims | null {
  let i = 2; // after SOI
  while (i + 3 < b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    if (marker === 0xff) { i += 1; continue; } // fill byte
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
    if (marker === 0xd9 || marker === 0xda) return null; // EOI / SOS before any SOF
    const len = (b[i + 2] << 8) | b[i + 3];
    if (len < 2) return null;
    // SOF0..SOF15 except DHT (C4) · JPG (C8) · DAC (CC)
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (i + 8 >= b.length) return null;
      const height = (b[i + 5] << 8) | b[i + 6];
      const width = (b[i + 7] << 8) | b[i + 8];
      return width > 0 && height > 0 ? { width, height } : null;
    }
    i += 2 + len;
  }
  return null;
}

/** Real width × height of a JPEG or PNG from its header · null = not JPEG/PNG or unreadable. */
export function readImageDims(bytes: Uint8Array): Dims | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return pngDims(bytes);
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return jpegDims(bytes);
  return null;
}

// ---------------------------------------------------------------------------
// DESIGN 5.1 resize
// ---------------------------------------------------------------------------

/** Long side → size, keep aspect; short side = Math.round(short × size ÷ long) ≥ 1 (= Python floor(x + 0.5)). */
export function resizedDims(width: number, height: number, size: number): [number, number] {
  if (!(width > 0 && height > 0)) throw new Error(`bad image size ${width}x${height}`);
  if (!(size > 0)) throw new Error(`bad IMAGE_SIZE ${size}`);
  if (width >= height) return [size, Math.max(1, Math.round((height * size) / width))];
  return [Math.max(1, Math.round((width * size) / height)), size];
}

/** The part of sharp's API used here (lets tests pass a spy). */
export interface SharpPipeline {
  metadata(): Promise<{ width?: number; height?: number }>;
  removeAlpha(): SharpPipeline;
  resize(width: number, height: number, options: { kernel: 'cubic'; fit: 'fill' }): SharpPipeline;
  jpeg(options: { quality: number }): SharpPipeline;
  toBuffer(): Promise<Buffer>;
}
export type SharpFactory = (input: Uint8Array) => SharpPipeline;

export class SharpMissingError extends Error {
  constructor(cause: unknown) {
    super(`sharp is not installed · cannot resize to IMAGE_SIZE (DESIGN 5.1): ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = 'SharpMissingError';
  }
}

let sharpModule: Promise<SharpFactory> | undefined;

/**
 * sharp is loaded lazily so a broken native install only fails the resize (and the item),
 * not every module that imports lib/image.ts. Next.js keeps sharp external on the server.
 */
export function loadSharp(): Promise<SharpFactory> {
  sharpModule ??= import('sharp')
    .then((m) => {
      const f = ((m as { default?: unknown }).default ?? m) as unknown;
      if (typeof f !== 'function') throw new Error('sharp export is not a function');
      return f as SharpFactory;
    })
    .catch((e: unknown) => {
      sharpModule = undefined; // allow a later retry
      throw new SharpMissingError(e);
    });
  return sharpModule;
}

export interface Resized {
  dataUrl: string;
  /** JPEG bytes that were base64-encoded into dataUrl. */
  jpeg: Buffer;
  width: number;
  height: number;
}

/**
 * DESIGN 5.1: drop alpha (= Pillow convert('RGB')) · resize the long side to `size` with the
 * cubic kernel (= Pillow BICUBIC) · JPEG quality 95 → data:image/jpeg;base64.
 * An image already at the target size is only re-encoded (Pillow skips resize too).
 */
export async function resizeForModel(
  bytes: Uint8Array,
  size: number = imageSizeFromEnv(),
  sharpImpl?: SharpFactory,
): Promise<Resized> {
  const sharp = sharpImpl ?? (await loadSharp());
  const meta = await sharp(bytes).metadata();
  const [w, h] = resizedDims(meta.width ?? 0, meta.height ?? 0, size);
  let p = sharp(bytes).removeAlpha();
  if (w !== meta.width || h !== meta.height) p = p.resize(w, h, { kernel: 'cubic', fit: 'fill' });
  const jpeg = await p.jpeg({ quality: JPEG_QUALITY }).toBuffer();
  return { dataUrl: `data:image/jpeg;base64,${jpeg.toString('base64')}`, jpeg, width: w, height: h };
}

/** Image bytes → the data URL the dispatcher sends (DESIGN 5.1). */
export async function imageDataUrl(bytes: Uint8Array, size: number = imageSizeFromEnv()): Promise<string> {
  return (await resizeForModel(bytes, size)).dataUrl;
}
