import { describe, expect, it } from 'vitest';
import {
  MAX_FILE_BYTES,
  MAX_URGENT_STREAK,
  alertAttr,
  exceedsPendingCap,
  isRed,
  nextGroup,
  okRateDenominator,
  okRateText,
  rate10,
  retryAfter,
  sniffImageType,
  statusOf,
  validateBatch,
  validateOverride,
  worst,
  type BatchFile,
  type RuleStatus,
} from '../lib/rules';
import { rawFromCompletion, toAnswer } from '../lib/answer';
import { mockCompletion } from './mock-sim';

// ---------------------------------------------------------------------------
// R1–R4 · G7 · mock (TEST-DATA section 2)
// ---------------------------------------------------------------------------

type Case = { id: string; file: string; w: number; h: number; conf: number; len: number; cat: string; want: RuleStatus };

const A = 'Apparel';
const P = 'Personal Care';

const CASES: Case[] = [
  { id: 'TC-R1-1', file: 'kA_f49_d100.jpg', w: 60, h: 80, conf: 49, len: 100, cat: A, want: 'ALERT' },
  { id: 'TC-R1-2', file: 'kA_f50_d100.jpg', w: 60, h: 80, conf: 50, len: 100, cat: A, want: 'WARN' },
  { id: 'TC-R1-3', file: 'kA_f51_d100.jpg', w: 60, h: 80, conf: 51, len: 100, cat: A, want: 'WARN' },
  { id: 'TC-R1-4', file: 'kA_f79_d100.jpg', w: 60, h: 80, conf: 79, len: 100, cat: A, want: 'WARN' },
  { id: 'TC-R1-5', file: 'kA_f80_d100.jpg', w: 60, h: 80, conf: 80, len: 100, cat: A, want: 'OK' },
  { id: 'TC-R1-6', file: 'kA_f81_d100.jpg', w: 60, h: 80, conf: 81, len: 100, cat: A, want: 'OK' },
  { id: 'TC-R1-7a', file: 'kA_f0_d100.jpg', w: 60, h: 80, conf: 0, len: 100, cat: A, want: 'ALERT' },
  { id: 'TC-R1-7b', file: 'kA_f100_d100.jpg', w: 60, h: 80, conf: 100, len: 100, cat: A, want: 'OK' },
  { id: 'TC-R2-1', file: 'kA_f90_d19.jpg', w: 60, h: 80, conf: 90, len: 19, cat: A, want: 'WARN' },
  { id: 'TC-R2-2', file: 'kA_f90_d20.jpg', w: 60, h: 80, conf: 90, len: 20, cat: A, want: 'OK' },
  { id: 'TC-R2-3', file: 'kA_f90_d21.jpg', w: 60, h: 80, conf: 90, len: 21, cat: A, want: 'OK' },
  { id: 'TC-R2-4', file: 'kA_f90_d199.jpg', w: 60, h: 80, conf: 90, len: 199, cat: A, want: 'OK' },
  { id: 'TC-R2-5', file: 'kA_f90_d200.jpg', w: 60, h: 80, conf: 90, len: 200, cat: A, want: 'OK' },
  { id: 'TC-R2-6', file: 'kA_f90_d201.jpg', w: 60, h: 80, conf: 90, len: 201, cat: A, want: 'WARN' },
  { id: 'TC-R2-7', file: 'kA_f90_d0.jpg', w: 60, h: 80, conf: 90, len: 0, cat: A, want: 'WARN' },
  { id: 'TC-R3-1', file: 'kP_f90_d100.jpg', w: 60, h: 80, conf: 90, len: 100, cat: P, want: 'WARN' },
  { id: 'TC-R3-2', file: 'kA_f90_d100.jpg', w: 60, h: 80, conf: 90, len: 100, cat: A, want: 'OK' },
  { id: 'TC-R3-3', file: 'kC_f90_d100.jpg', w: 60, h: 80, conf: 90, len: 100, cat: 'Accessories', want: 'OK' },
  { id: 'TC-R3-4', file: 'kF_f90_d100.jpg', w: 60, h: 80, conf: 90, len: 100, cat: 'Footwear', want: 'OK' },
  { id: 'TC-R4-1', file: 'kA_f90_d100_w49.jpg', w: 49, h: 80, conf: 90, len: 100, cat: A, want: 'INVALID' },
  { id: 'TC-R4-2', file: 'kA_f90_d100_w50.jpg', w: 50, h: 80, conf: 90, len: 100, cat: A, want: 'OK' },
  { id: 'TC-R4-3', file: 'kA_f90_d100_w51.jpg', w: 51, h: 80, conf: 90, len: 100, cat: A, want: 'OK' },
  { id: 'TC-R4-4', file: 'kA_f90_d100_h49.jpg', w: 80, h: 49, conf: 90, len: 100, cat: A, want: 'INVALID' },
  { id: 'TC-PRI-1', file: 'kP_f40_d100.jpg', w: 60, h: 80, conf: 40, len: 100, cat: P, want: 'ALERT' },
  { id: 'TC-PRI-2', file: 'kA_f40_d100_w49.jpg', w: 49, h: 80, conf: 40, len: 100, cat: A, want: 'INVALID' },
  { id: 'TC-PRI-3', file: 'kP_f90_d19.jpg', w: 60, h: 80, conf: 90, len: 19, cat: P, want: 'WARN' },
  { id: 'TC-PRI-4', file: 'kP_f60_d250.jpg', w: 60, h: 80, conf: 60, len: 250, cat: P, want: 'WARN' },
  { id: 'TC-MOCK-1', file: 'shirt.jpg', w: 60, h: 80, conf: 90, len: 100, cat: A, want: 'OK' },
  { id: 'TC-MOCK-2', file: 'kC_f85_d30_a.jpg', w: 60, h: 80, conf: 85, len: 30, cat: 'Accessories', want: 'OK' },
  { id: 'TC-MOCK-3a', file: 'kA_f101_d100.jpg', w: 60, h: 80, conf: 90, len: 100, cat: A, want: 'OK' },
  { id: 'TC-MOCK-3b', file: 'kA_f90_d2001.jpg', w: 60, h: 80, conf: 90, len: 100, cat: A, want: 'OK' },
  { id: 'TC-MOCK-4', file: 'kP_f90_d100.png', w: 60, h: 80, conf: 90, len: 100, cat: P, want: 'WARN' },
];

describe('statusOf · R1–R4 · G7 (values from TEST-DATA)', () => {
  for (const c of CASES) {
    it(`${c.id} ${c.file} ${c.w}x${c.h} conf=${c.conf} L=${c.len} → ${c.want}`, () => {
      expect(statusOf({ category: c.cat, conf_pct: c.conf, desc_len: c.len }, { width: c.w, height: c.h })).toBe(c.want);
    });
  }
});

describe('mock completion → rawFromCompletion → toAnswer → statusOf', () => {
  for (const c of CASES) {
    it(`${c.id} ${c.file}`, () => {
      const raw = rawFromCompletion(mockCompletion(c.file));
      expect(raw).not.toBeNull();
      expect(raw!.logprobs).toHaveLength(1);
      expect(raw!.logprobs[0].token).toBe(c.cat);
      const a = toAnswer(raw);
      expect(a).not.toBeNull();
      expect(a!.category).toBe(c.cat);
      expect(a!.gender).toBe('Unisex');
      expect(a!.colour).toBe('Black');
      expect(a!.conf_pct).toBe(c.conf);
      expect(a!.desc_len).toBe(c.len);
      expect(statusOf(a!, { width: c.w, height: c.h })).toBe(c.want);
    });
  }

  it('mock logprob gives conf_pct = f for every f in 0..100', () => {
    for (let f = 0; f <= 100; f++) {
      const a = toAnswer(rawFromCompletion(mockCompletion(`kA_f${f}_d100.jpg`)));
      expect(a?.conf_pct).toBe(f);
    }
  });
});

describe('R3 · case-insensitive after trim', () => {
  it.each(['personal care', '  PERSONAL CARE ', 'Personal Care'])('%j → WARN', (cat) => {
    expect(statusOf({ category: cat, conf_pct: 90, desc_len: 100 }, { width: 60, height: 80 })).toBe('WARN');
  });
});

describe('worst · G7', () => {
  it('INVALID > ALERT > WARN > OK', () => {
    expect(worst([])).toBe('OK');
    expect(worst(['OK', 'WARN'])).toBe('WARN');
    expect(worst(['WARN', 'ALERT', 'OK'])).toBe('ALERT');
    expect(worst(['ALERT', 'INVALID', 'WARN'])).toBe('INVALID');
    expect(worst(['INVALID', 'OK'])).toBe('INVALID');
  });
});

// ---------------------------------------------------------------------------
// G1 · G2 · G3
// ---------------------------------------------------------------------------

const JPEG_HEAD = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const PNG_HEAD = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const GIF_HEAD = new TextEncoder().encode('GIF89a\x3c\x00\x50\x00');

const jpg = (name: string, size = 2048): BatchFile => ({ name, size, bytes: JPEG_HEAD });
const many = (n: number) => Array.from({ length: n }, (_, i) => jpg(`kA_f90_d100_${i + 1}.jpg`));

describe('validateBatch · G1', () => {
  it('TC-G1-1 0 files → reject', () => {
    const r = validateBatch([], false);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.rule).toBe('G1');
      expect(r.error.length).toBeGreaterThan(0);
    }
  });
  it.each([
    ['TC-G1-2', 1, true],
    ['TC-G1-3', 29, true],
    ['TC-G1-4', 30, true],
    ['TC-G1-5', 31, false],
  ])('%s %i files → ok=%s', (_id, n, ok) => {
    const r = validateBatch(many(n), false);
    expect(r.ok).toBe(ok);
    if (!r.ok) expect(r.rule).toBe('G1');
  });
  it('2 files → accept', () => expect(validateBatch(many(2), false).ok).toBe(true));
});

describe('validateBatch · G2', () => {
  it('TC-G2-1 5,242,879 bytes → accept', () => {
    expect(validateBatch([jpg('kA_f90_d100_m1.jpg', 5_242_879)], false).ok).toBe(true);
  });
  it('TC-G2-2 5,242,880 bytes → accept', () => {
    expect(MAX_FILE_BYTES).toBe(5_242_880);
    expect(validateBatch([jpg('kA_f90_d100_eq.jpg', 5_242_880)], false).ok).toBe(true);
  });
  it('TC-G2-3 5,242,881 bytes + 2 good files → whole batch rejected', () => {
    const r = validateBatch([jpg('a.jpg'), jpg('kA_f90_d100_p1.jpg', 5_242_881), jpg('b.jpg')], false);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.rule).toBe('G2');
      expect(r.error).toContain('kA_f90_d100_p1.jpg');
    }
  });
  it('size defaults to bytes.length', () => {
    const big = new Uint8Array(MAX_FILE_BYTES + 1);
    big.set(JPEG_HEAD);
    expect(validateBatch([{ name: 'x.jpg', bytes: big }], false).ok).toBe(false);
    expect(validateBatch([{ name: 'x.jpg', bytes: big.subarray(0, MAX_FILE_BYTES) }], false).ok).toBe(true);
  });
  it('TC-G2-4 PNG → accept', () => {
    const r = validateBatch([{ name: 'kA_f90_d100.png', size: 1024, bytes: PNG_HEAD }], false);
    expect(r).toEqual({ ok: true, kinds: ['png'] });
  });
  it('TC-G2-5 GIF → reject', () => {
    const r = validateBatch([{ name: 'kA_f90_d100.gif', size: 1024, bytes: GIF_HEAD }], false);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.rule).toBe('G2');
  });
  it('TC-G2-6 text file named .jpg → reject (magic bytes)', () => {
    const bytes = new TextEncoder().encode('this is not an image');
    expect(bytes.length).toBe(20);
    const r = validateBatch([{ name: 'fake.jpg', size: 20, bytes }], false);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.rule).toBe('G2');
  });
  it('sniffImageType', () => {
    expect(sniffImageType(JPEG_HEAD)).toBe('jpeg');
    expect(sniffImageType(PNG_HEAD)).toBe('png');
    expect(sniffImageType(GIF_HEAD)).toBeNull();
    expect(sniffImageType(new Uint8Array([0xff, 0xd8]))).toBeNull();
    expect(sniffImageType(new Uint8Array())).toBeNull();
  });
});

describe('validateBatch · G3', () => {
  it.each([
    ['TC-G3-1', 4, true, true],
    ['TC-G3-2', 5, true, true],
    ['TC-G3-3', 6, true, false],
    ['TC-G3-4', 6, false, true],
  ])('%s %i files urgent=%s → ok=%s', (_id, n, urgent, ok) => {
    const r = validateBatch(many(n), urgent);
    expect(r.ok).toBe(ok);
    if (!r.ok) expect(r.rule).toBe('G3');
  });
});

// ---------------------------------------------------------------------------
// G4 helper
// ---------------------------------------------------------------------------

describe('nextGroup · G4', () => {
  it('urgent first, at most 4 in a row while normal waits', () => {
    expect(MAX_URGENT_STREAK).toBe(4);
    expect(nextGroup(3, true, true)).toBe('urgent');
    expect(nextGroup(4, true, true)).toBe('normal');
    expect(nextGroup(4, true, false)).toBe('urgent');
    expect(nextGroup(9, true, false)).toBe('urgent');
    expect(nextGroup(0, false, true)).toBe('normal');
    expect(nextGroup(0, false, false)).toBeNull();
  });
  it('TC-G4-1 sequence U U U U N U U U U N U U N…', () => {
    let u = 10, n = 10, streak = 0;
    const seq: string[] = [];
    for (;;) {
      const g = nextGroup(streak, u > 0, n > 0);
      if (!g) break;
      if (g === 'urgent') { u--; streak++; seq.push('U'); } else { n--; streak = 0; seq.push('N'); }
    }
    expect(seq.join(' ')).toBe('U U U U N U U U U N U U N N N N N N N N');
  });
});

// ---------------------------------------------------------------------------
// G6
// ---------------------------------------------------------------------------

describe('exceedsPendingCap + retryAfter · G6', () => {
  it.each([
    ['TC-G6-1', 170, 29, false, false, null],
    ['TC-G6-2', 170, 30, false, false, null],
    ['TC-G6-3', 200, 1, false, true, 60],
    ['TC-G6-4', 200, 8, false, true, 60],
    ['TC-G6-5', 200, 9, false, true, 120],
    ['TC-G6-6', 190, 27, false, true, 180],
    ['TC-G6-7', 200, 5, true, false, null],
    ['TC-G6-8', 200, 1, false, true, 60],
  ] as const)('%s P=%i n=%i urgent=%s → 429=%s Retry-After=%s', (_id, p, n, urgent, over, ra) => {
    expect(exceedsPendingCap(p, n, urgent)).toBe(over);
    if (ra !== null) expect(retryAfter(p, n)).toBe(ra);
  });
  it('P + n = 199 / 200 / 201', () => {
    expect(exceedsPendingCap(150, 49)).toBe(false);
    expect(exceedsPendingCap(150, 50)).toBe(false);
    expect(exceedsPendingCap(150, 51)).toBe(true);
  });
  it('Retry-After over 8 / 9 / 16 / 17', () => {
    expect(retryAfter(200, 8)).toBe(60);
    expect(retryAfter(200, 9)).toBe(120);
    expect(retryAfter(200, 16)).toBe(120);
    expect(retryAfter(200, 17)).toBe(180);
    expect(retryAfter(100, 1)).toBe(60);
  });
});

// ---------------------------------------------------------------------------
// G8
// ---------------------------------------------------------------------------

describe('validateOverride · G8', () => {
  it('TC-G8-1 9 code points → reject', () => {
    const r = validateOverride('WARN', 'หมวดผิด12');
    expect(r.ok).toBe(false);
  });
  it('TC-G8-2 10 code points → accept', () => {
    expect(validateOverride('WARN', 'หมวดผิด123')).toEqual({ ok: true, status: 'WARN', reason: 'หมวดผิด123' });
  });
  it('TC-G8-3 11 code points → accept', () => {
    expect(validateOverride('WARN', 'หมวดผิด1234').ok).toBe(true);
  });
  it('TC-G8-4 surrounding spaces do not count', () => {
    expect(validateOverride('WARN', '   abcdefghi   ').ok).toBe(false);
    expect(validateOverride('WARN', '   abcdefghij   ')).toEqual({ ok: true, status: 'WARN', reason: 'abcdefghij' });
  });
  it('emoji counts as one code point', () => {
    expect(validateOverride('OK', '😀😀😀😀😀😀😀😀😀').ok).toBe(false);
    expect(validateOverride('OK', '😀😀😀😀😀😀😀😀😀😀').ok).toBe(true);
  });
  it('status must be OK / WARN / ALERT / INVALID', () => {
    for (const s of ['OK', 'WARN', 'ALERT', 'INVALID']) expect(validateOverride(s, 'reason long enough').ok).toBe(true);
    for (const s of ['ERROR', 'QUEUED', 'ok', '', null, 3]) expect(validateOverride(s, 'reason long enough').ok).toBe(false);
  });
  it('missing reason → reject', () => {
    expect(validateOverride('OK', undefined).ok).toBe(false);
    expect(validateOverride('OK', 12345678901).ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// G9 · G10
// ---------------------------------------------------------------------------

describe('rate10 / okRateText / isRed · G9 G10', () => {
  it.each([
    ['TC-G9-1', 0, 0, 0, 'NA', 'none'],
    ['TC-G9-2', 7, 2, 1, '70.0', 'red'],
    ['TC-G9-3', 2, 1, 0, '66.7', 'red'],
    ['TC-G9-4', 1, 15, 0, '6.3', 'red'],
    ['TC-G10-1', 125, 42, 0, '74.9', 'red'],
    ['TC-G10-2', 3, 1, 0, '75.0', 'none'],
    ['TC-G10-3', 127, 42, 0, '75.1', 'none'],
    ['TC-G9-5', 2, 2, 0, '50.0', 'red'],
  ] as const)('%s OK=%i WARN=%i ALERT=%i → %s %s', (_id, ok, warn, alert, text, attr) => {
    const d = okRateDenominator({ ok, warn, alert, invalid: 2, error: 1 });
    expect(d).toBe(ok + warn + alert);
    expect(okRateText(ok, d)).toBe(text);
    expect(alertAttr(ok, d)).toBe(attr);
    expect(isRed(ok, d)).toBe(attr === 'red');
  });
  it.each([
    [125, 167, 749],
    [3, 4, 750],
    [127, 169, 751],
    [2, 3, 667],
    [1, 16, 63],
    [7, 10, 700],
    [0, 5, 0],
    [5, 5, 1000],
  ])('rate10(%i, %i) = %i', (ok, d, want) => {
    expect(rate10(ok, d)).toBe(want);
  });
  it('D = 0 → null / NA / not red', () => {
    expect(rate10(0, 0)).toBeNull();
    expect(okRateText(0, 0)).toBe('NA');
    expect(isRed(0, 0)).toBe(false);
  });
  it('0.0 and 100.0 format', () => {
    expect(okRateText(0, 3)).toBe('0.0');
    expect(okRateText(3, 3)).toBe('100.0');
  });
});
