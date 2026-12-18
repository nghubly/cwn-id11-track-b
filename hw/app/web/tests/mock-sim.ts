// Test helper: builds a chat completion exactly as DESIGN 7 part 3 describes the mock upstream.

const CATS: Record<string, string> = { A: 'Apparel', C: 'Accessories', F: 'Footwear', P: 'Personal Care' };
const FILLER = 'ShopSnapMockItem';

export function mockParams(name: string): { category: string; f: number; d: number } {
  const m = /^k([ACFP])_f(\d+)_d(\d+)/.exec(name);
  if (m) {
    const f = Number(m[2]);
    const d = Number(m[3]);
    if (f <= 100 && d <= 2000) return { category: CATS[m[1]], f, d };
  }
  return { category: 'Apparel', f: 90, d: 100 };
}

export function mockCompletion(name: string) {
  const { category, f, d } = mockParams(name);
  const desc = FILLER.repeat(Math.ceil(d / FILLER.length) + 1).slice(0, d);
  const head = '{"category": "';
  const rest = `", "gender": "Unisex", "colour": "Black", "description": "${desc}"}`;
  const content = head + category + rest;
  const lp = f === 100 ? 0 : Math.log((f + 0.5) / 100);
  return {
    id: 'chatcmpl-mock',
    model: 'trained',
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content },
        logprobs: {
          content: [
            { token: head, logprob: 0, top_logprobs: [] },
            { token: category, logprob: lp, top_logprobs: [] },
            { token: rest, logprob: 0, top_logprobs: [] },
          ],
        },
        finish_reason: 'stop',
      },
    ],
    usage: { prompt_tokens: 100, completion_tokens: 3, total_tokens: 103 },
  };
}
