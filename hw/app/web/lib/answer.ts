// Model output → answer (DESIGN 5.2). Ported to ai/eval/answer.py; keep both in sync.

import { DESC_LEN_CAP } from './rules';

export interface TokenLogprob {
  token: string;
  logprob: number;
}

/** What is stored as items.raw. */
export interface Raw {
  text: string;
  /** Tokens that overlap the characters of the `category` value, in order. */
  logprobs: TokenLogprob[];
  completion_tokens: number | null;
}

export interface Answer {
  category: string;
  gender: string;
  colour: string;
  conf_pct: number;
  desc_len: number;
}

export interface Label {
  category: string;
  gender: string;
  colour: string;
  description: string;
}

const FIELDS = ['category', 'gender', 'colour', 'description'] as const;

/** JSON.parse(text) with the 4 string fields (trimmed) · otherwise null. */
export function parseLabel(text: unknown): Label | null {
  if (typeof text !== 'string') return null;
  let obj: unknown;
  try {
    obj = JSON.parse(text);
  } catch {
    return null;
  }
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const o = obj as Record<string, unknown>;
  for (const k of FIELDS) if (typeof o[k] !== 'string') return null;
  return {
    category: (o.category as string).trim(),
    gender: (o.gender as string).trim(),
    colour: (o.colour as string).trim(),
    description: (o.description as string).trim(),
  };
}

// ---------------------------------------------------------------------------
// Locating the `category` value inside raw text
// ---------------------------------------------------------------------------

function skipWs(s: string, i: number): number {
  while (i < s.length && (s[i] === ' ' || s[i] === '\t' || s[i] === '\n' || s[i] === '\r')) i++;
  return i;
}

/** s[i] is the opening quote · returns index just after the closing quote, or -1. */
function scanString(s: string, i: number): number {
  i++;
  while (i < s.length) {
    const c = s[i];
    if (c === '\\') i += 2;
    else if (c === '"') return i + 1;
    else i++;
  }
  return -1;
}

/** Skip any JSON value starting at i · returns index after it, or -1. */
function scanValue(s: string, i: number): number {
  if (s[i] === '"') return scanString(s, i);
  if (s[i] === '{' || s[i] === '[') {
    let depth = 0;
    while (i < s.length) {
      const c = s[i];
      if (c === '"') {
        i = scanString(s, i);
        if (i < 0) return -1;
        continue;
      }
      if (c === '{' || c === '[') depth++;
      else if (c === '}' || c === ']') {
        depth--;
        if (depth === 0) return i + 1;
      }
      i++;
    }
    return -1;
  }
  while (i < s.length && !',}] \t\n\r'.includes(s[i])) i++;
  return i;
}

/**
 * Character range [vs, ve) of the `category` string value (between its quotes)
 * in a top-level JSON object. The last occurrence wins, like JSON.parse.
 */
export function categoryRange(text: string): [number, number] | null {
  let i = skipWs(text, 0);
  if (text[i] !== '{') return null;
  i = skipWs(text, i + 1);
  let found: [number, number] | null = null;
  while (i < text.length && text[i] !== '}') {
    if (text[i] !== '"') return found;
    const keyEnd = scanString(text, i);
    if (keyEnd < 0) return found;
    let key: string;
    try {
      key = JSON.parse(text.slice(i, keyEnd));
    } catch {
      return found;
    }
    i = skipWs(text, keyEnd);
    if (text[i] !== ':') return found;
    i = skipWs(text, i + 1);
    const vStart = i;
    const vEnd = scanValue(text, i);
    if (vEnd < 0) return found;
    if (key === 'category' && text[vStart] === '"') found = [vStart + 1, vEnd - 1];
    i = skipWs(text, vEnd);
    if (text[i] === ',') i = skipWs(text, i + 1);
  }
  return found;
}

/**
 * Tokens whose [start, end) overlaps the category value range.
 * The joined tokens must reproduce the text at least up to the end of the value.
 */
export function categoryLogprobs(text: string, tokens: readonly TokenLogprob[]): TokenLogprob[] | null {
  const range = categoryRange(text);
  if (!range) return null;
  const [vs, ve] = range;
  const out: TokenLogprob[] = [];
  let pos = 0;
  for (const t of tokens) {
    if (pos >= ve) break;
    const tok = String(t.token ?? '');
    const start = pos;
    const end = pos + tok.length;
    if (!text.startsWith(tok, start)) return null;
    if (start < ve && end > vs) out.push({ token: tok, logprob: Number(t.logprob) });
    pos = end;
  }
  if (pos < ve) return null;
  return out;
}

/** OpenAI / vLLM chat completion (stream: false) → raw. Null when there is no message content. */
export function rawFromCompletion(resp: unknown): Raw | null {
  const r = resp as {
    choices?: { message?: { content?: unknown }; logprobs?: { content?: unknown } | null }[];
    usage?: { completion_tokens?: unknown } | null;
  } | null;
  const choice = r?.choices?.[0];
  const text = choice?.message?.content;
  if (typeof text !== 'string') return null;
  const content = choice?.logprobs?.content;
  const tokens: TokenLogprob[] = Array.isArray(content)
    ? content.map((c: { token?: unknown; logprob?: unknown }) => ({ token: String(c?.token ?? ''), logprob: Number(c?.logprob) }))
    : [];
  const ct = r?.usage?.completion_tokens;
  return {
    text,
    logprobs: categoryLogprobs(text, tokens) ?? [],
    completion_tokens: typeof ct === 'number' ? ct : null,
  };
}

/**
 * raw → answer · null = not a success (G5).
 * conf_pct = min(100, ⌊exp(Σ logprob) × 100⌋) · desc_len = code points of description.trim(), capped.
 */
export function toAnswer(raw: Pick<Raw, 'text' | 'logprobs'> | null | undefined): Answer | null {
  if (!raw) return null;
  const label = parseLabel(raw.text);
  if (!label) return null;
  if (!Array.isArray(raw.logprobs) || raw.logprobs.length === 0) return null;
  let sum = 0;
  for (const t of raw.logprobs) {
    const lp = Number(t?.logprob);
    if (!Number.isFinite(lp)) return null;
    sum += lp;
  }
  const conf_pct = Math.max(0, Math.min(100, Math.floor(Math.exp(sum) * 100)));
  const desc_len = Math.min(DESC_LEN_CAP, [...label.description].length);
  return {
    category: label.category,
    gender: label.gender,
    colour: label.colour,
    conf_pct,
    desc_len,
  };
}
