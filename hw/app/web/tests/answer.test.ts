import { describe, expect, it } from 'vitest';
import { categoryLogprobs, categoryRange, parseLabel, rawFromCompletion, toAnswer, type TokenLogprob } from '../lib/answer';
import { DESC_LEN_CAP } from '../lib/rules';

const ANS1 =
  '{"category": "Apparel", "gender": "Men", "colour": "Navy Blue", "description": "Navy blue men\'s round neck cotton T-shirt."}';
const ANS2 = '{"category": "Personal Care", "gender": "Women", "colour": "Pink", "description": "Pink lipstick"}';

function completion(tokens: TokenLogprob[], completion_tokens = tokens.length) {
  return {
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: tokens.map((t) => t.token).join('') },
        logprobs: { content: tokens.map((t) => ({ ...t, top_logprobs: [] })) },
        finish_reason: 'stop',
      },
    ],
    usage: { prompt_tokens: 412, completion_tokens, total_tokens: 412 + completion_tokens },
  };
}

/** Split text into tokens at the given cut points; logprob per token from the map (default -0.5). */
function tokenize(text: string, cuts: number[], lp: Record<string, number>): TokenLogprob[] {
  const pts = [0, ...cuts, text.length];
  const out: TokenLogprob[] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const token = text.slice(pts[i], pts[i + 1]);
    out.push({ token, logprob: lp[token] ?? -0.5 });
  }
  return out;
}

describe('toAnswer · TEST-DATA section 3', () => {
  it('TC-ANS-1', () => {
    const a = toAnswer({ text: ANS1, logprobs: [{ token: 'App', logprob: -0.02 }, { token: 'arel', logprob: -0.01 }] });
    expect(a).toEqual({ category: 'Apparel', gender: 'Men', colour: 'Navy Blue', conf_pct: 97, desc_len: 42 });
  });

  it('TC-ANS-2', () => {
    const a = toAnswer({ text: ANS2, logprobs: [{ token: ' Personal', logprob: -0.3 }, { token: ' Care', logprob: -0.18 }] });
    expect(a).toEqual({ category: 'Personal Care', gender: 'Women', colour: 'Pink', conf_pct: 61, desc_len: 13 });
  });

  it('TC-ANS-3 missing colour / description → null', () => {
    expect(toAnswer({ text: '{"category": "Footwear", "gender": "Men"}', logprobs: [{ token: 'Foot', logprob: -0.1 }] })).toBeNull();
  });

  it('TC-ANS-4 not JSON → null', () => {
    expect(toAnswer({ text: 'Sorry, I cannot label this image.', logprobs: [{ token: 'x', logprob: 0 }] })).toBeNull();
  });

  it('TC-ANS-5 trim category and description · logprob -0.0 → 100', () => {
    const text = '{"category": "  Apparel  ", "gender": "Men", "colour": "Black", "description": "  abc  "}';
    const a = toAnswer({ text, logprobs: [{ token: '  Apparel  ', logprob: -0.0 }] });
    expect(a).toEqual({ category: 'Apparel', gender: 'Men', colour: 'Black', conf_pct: 100, desc_len: 3 });
  });
});

describe('toAnswer · other inputs', () => {
  it('non-string field → null', () => {
    const text = '{"category": "Apparel", "gender": "Men", "colour": 3, "description": "x"}';
    expect(toAnswer({ text, logprobs: [{ token: 'Apparel', logprob: 0 }] })).toBeNull();
  });
  it('array / null JSON → null', () => {
    expect(toAnswer({ text: '[1,2]', logprobs: [{ token: 'a', logprob: 0 }] })).toBeNull();
    expect(toAnswer({ text: 'null', logprobs: [{ token: 'a', logprob: 0 }] })).toBeNull();
    expect(toAnswer(null)).toBeNull();
  });
  it('no category tokens → null', () => {
    expect(toAnswer({ text: ANS1, logprobs: [] })).toBeNull();
  });
  it('non-finite logprob → null', () => {
    expect(toAnswer({ text: ANS1, logprobs: [{ token: 'Apparel', logprob: Number.NaN }] })).toBeNull();
  });
  it('positive sum is capped at 100', () => {
    expect(toAnswer({ text: ANS1, logprobs: [{ token: 'Apparel', logprob: 0.2 }] })?.conf_pct).toBe(100);
  });
  it('very negative sum → 0', () => {
    expect(toAnswer({ text: ANS1, logprobs: [{ token: 'Apparel', logprob: -50 }] })?.conf_pct).toBe(0);
  });
  it('desc_len counts code points (Thai, emoji) and is capped', () => {
    const t = (d: string) => JSON.stringify({ category: 'Apparel', gender: 'Men', colour: 'Red', description: d });
    const lp = [{ token: 'Apparel', logprob: 0 }];
    expect(toAnswer({ text: t('เสื้อยืด'), logprobs: lp })?.desc_len).toBe(8);
    expect(toAnswer({ text: t('😀😀 '), logprobs: lp })?.desc_len).toBe(2);
    expect(toAnswer({ text: t('x'.repeat(2500)), logprobs: lp })?.desc_len).toBe(DESC_LEN_CAP);
  });
});

describe('parseLabel', () => {
  it('returns trimmed 4 fields', () => {
    expect(parseLabel(ANS2)).toEqual({ category: 'Personal Care', gender: 'Women', colour: 'Pink', description: 'Pink lipstick' });
    expect(parseLabel('{"category": "A"}')).toBeNull();
    expect(parseLabel(42)).toBeNull();
  });
});

describe('categoryRange / categoryLogprobs · DESIGN 5.2 step 2', () => {
  it('finds the value between quotes', () => {
    const [vs, ve] = categoryRange(ANS1)!;
    expect(ANS1.slice(vs, ve)).toBe('Apparel');
    const [s2, e2] = categoryRange(ANS2)!;
    expect(ANS2.slice(s2, e2)).toBe('Personal Care');
  });
  it('category not first · nested values and escaped quotes before it', () => {
    const text = '{ "gender":"Men" , "meta": {"category": "X", "a": [1, "}"]}, "note": "say \\"category\\"", "category" : "Foot\\"wear", "colour": "Red"}';
    const [vs, ve] = categoryRange(text)!;
    expect(text.slice(vs, ve)).toBe('Foot\\"wear');
  });
  it('no category key / not an object → null', () => {
    expect(categoryRange('{"gender": "Men"}')).toBeNull();
    expect(categoryRange('hello')).toBeNull();
    expect(categoryRange('{"category": 5}')).toBeNull();
  });
  it('keeps every token overlapping [vs, ve) in order', () => {
    // tokens: {"  category  ":  ' "App'  'arel'  '",'  rest...
    const head = '{"category":';
    const cuts = [2, 10, head.length, head.length + 5, head.length + 9, head.length + 11];
    const toks = tokenize(ANS1, cuts, { ' "App': -0.02, arel: -0.01 });
    expect(toks.map((t) => t.token).slice(3, 6)).toEqual([' "App', 'arel', '",']);
    const got = categoryLogprobs(ANS1, toks)!;
    expect(got).toEqual([{ token: ' "App', logprob: -0.02 }, { token: 'arel', logprob: -0.01 }]);
  });
  it('a token that straddles the closing quote is kept', () => {
    const text = ANS2;
    const vs = text.indexOf('Personal');
    const cuts = [vs, vs + 8, vs + 14];
    const toks = tokenize(text, cuts, {});
    expect(toks[2].token).toBe(' Care"');
    expect(categoryLogprobs(text, toks)!.map((t) => t.token)).toEqual(['Personal', ' Care"']);
  });
  it('tokens that do not reproduce the text → null', () => {
    expect(categoryLogprobs(ANS1, [{ token: '{"cat', logprob: 0 }, { token: 'XX', logprob: 0 }])).toBeNull();
    expect(categoryLogprobs(ANS1, [{ token: '{"category": "App', logprob: 0 }])).toBeNull();
  });
  it('tokens after the value are not checked', () => {
    const head = ANS1.slice(0, ANS1.indexOf('Apparel'));
    const toks: TokenLogprob[] = [
      { token: head, logprob: 0 },
      { token: 'Apparel', logprob: -0.1 },
      { token: '�', logprob: 0 },
    ];
    expect(categoryLogprobs(ANS1, toks)).toEqual([{ token: 'Apparel', logprob: -0.1 }]);
  });
});

describe('rawFromCompletion + toAnswer (full upstream response)', () => {
  it('TC-ANS-1 as a vLLM-style response', () => {
    const vs = ANS1.indexOf('Apparel');
    const toks = tokenize(ANS1, [2, 10, 12, vs - 1, vs, vs + 3, vs + 7, vs + 9], { App: -0.02, arel: -0.01 });
    const raw = rawFromCompletion(completion(toks, 31))!;
    expect(raw.text).toBe(ANS1);
    expect(raw.completion_tokens).toBe(31);
    expect(raw.logprobs).toEqual([{ token: 'App', logprob: -0.02 }, { token: 'arel', logprob: -0.01 }]);
    expect(toAnswer(raw)).toEqual({ category: 'Apparel', gender: 'Men', colour: 'Navy Blue', conf_pct: 97, desc_len: 42 });
  });
  it('TC-ANS-2 as a vLLM-style response', () => {
    const vs = ANS2.indexOf('Personal');
    const toks = tokenize(ANS2, [vs - 1, vs + 8, vs + 13], { '"Personal': -0.3, ' Care': -0.18 });
    const raw = rawFromCompletion(completion(toks))!;
    expect(raw.logprobs.map((t) => t.token)).toEqual(['"Personal', ' Care']);
    expect(toAnswer(raw)?.conf_pct).toBe(61);
  });
  it('TC-ANS-4 text that is not JSON → raw kept, answer null', () => {
    const raw = rawFromCompletion(completion([{ token: 'Sorry, I cannot label this image.', logprob: -1 }]))!;
    expect(raw.text).toBe('Sorry, I cannot label this image.');
    expect(raw.logprobs).toEqual([]);
    expect(toAnswer(raw)).toBeNull();
  });
  it('no logprobs in response → answer null', () => {
    const resp = { choices: [{ message: { content: ANS1 } }], usage: { completion_tokens: 30 } };
    const raw = rawFromCompletion(resp)!;
    expect(raw.logprobs).toEqual([]);
    expect(toAnswer(raw)).toBeNull();
  });
  it('no choices / no content → null', () => {
    expect(rawFromCompletion({})).toBeNull();
    expect(rawFromCompletion(null)).toBeNull();
    expect(rawFromCompletion({ choices: [{ message: { content: null } }] })).toBeNull();
  });
});
