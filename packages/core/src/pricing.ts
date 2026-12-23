/** Above `above` prompt tokens (input plus cache) a reply bills at these prices instead. */
interface LongPrompt {
  above: number;
  input: number;
  output: number;
}

/**
 * Public API list prices in USD per million tokens (input, output), as of December 2026.
 * Used only to *estimate* cost; subscription users are not billed per token.
 * Longest prefix wins, so dated model ids resolve to their family. Retired models stay listed so
 * older conversations keep their estimate.
 */
const PRICES: ReadonlyArray<readonly [prefix: string, input: number, output: number, long?: LongPrompt]> = [
  // Anthropic
  ['claude-fable-5-2', 8, 40],
  ['claude-fable-5', 10, 50],
  ['claude-mythos-5', 10, 50],
  ['claude-opus-5-6', 4, 20],
  ['claude-opus-5-5', 4, 20],
  ['claude-opus-5', 5, 25],
  ['claude-opus-4-8', 5, 25],
  ['claude-opus-4-7', 5, 25],
  ['claude-opus-4-6', 5, 25],
  ['claude-opus-4-5', 5, 25],
  ['claude-opus-4-1', 15, 75],
  ['claude-opus-4', 15, 75],
  ['claude-sonnet-5', 2, 10],
  ['claude-sonnet-4', 3, 15],
  ['claude-3-7-sonnet', 3, 15],
  ['claude-haiku-5-5', 0.1, 0.5, { above: 100_000, input: 0.5, output: 2.5 }],
  ['claude-haiku-4-5', 1, 5],
  ['claude-3-5-haiku', 0.8, 4],
  // OpenAI
  ['gpt-6.3-astra', 8, 40],
  ['gpt-6.2-astra', 8, 40],
  ['gpt-6-astra', 10, 50],
  ['gpt-6.2-sol', 2, 10],
  ['gpt-6.1-sol', 2, 10],
  ['gpt-6-sol', 2, 10],
  ['gpt-6.1-terra', 1, 5],
  ['gpt-6-luna', 0.1, 0.5],
  // Google
  ['gemini-4-carbon', 4, 20],
  ['gemini-4-neon', 3, 15],
  ['gemini-helium', 1.5, 7.5],
  ['gemini-3.8-flash', 0.75, 3.75],
  ['gemini-3.5-flash-lite', 0.3, 2.5],
  ['gemini-3.1-pro', 2, 12],
  // xAI
  ['grok-4.7', 2, 6, { above: 200_000, input: 4, output: 12 }],
  ['grok-4.6', 2, 6],
  ['grok-4.5', 2, 6],
  ['grok-4.3', 1.25, 2.5],
  // Moonshot
  ['kimi-k3.2-flash', 0.3, 1.2],
  ['kimi-k3.1-pro-highspeed', 4, 20],
  ['kimi-k3.1-pro', 2, 10],
  ['kimi-k3', 3, 15],
];

export interface TokenUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
}

export const emptyUsage = (): TokenUsage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 });

/**
 * Merges another record of the same reply into `into`, keeping each field's largest value. Claude Code
 * writes one reply as several records, and their usage can grow while it streams (a subagent's first
 * record may say 8 output tokens and its last 258), so neither the first nor the last is always right.
 */
export function maxUsage(into: TokenUsage, from: TokenUsage): TokenUsage {
  for (const k of Object.keys(into) as Array<keyof TokenUsage>) into[k] = Math.max(into[k], from[k]);
  return into;
}

/** The price per million tokens of one reply; `promptTokens` picks the long-prompt price where there is one. */
export function priceFor(model: string | null | undefined, promptTokens = 0): { input: number; output: number } | null {
  if (!model) return null;
  let best: (typeof PRICES)[number] | null = null;
  for (const entry of PRICES) {
    if (model.startsWith(entry[0]) && (!best || entry[0].length > best[0].length)) best = entry;
  }
  if (!best) return null;
  const long = best[3];
  return long && promptTokens > long.above ? { input: long.input, output: long.output } : { input: best[1], output: best[2] };
}

/** Cache reads bill at 0.1x input, 5-minute cache writes at 1.25x and 1-hour writes at 2x. */
export function estimateCost(model: string | null | undefined, u: TokenUsage): number | null {
  const p = priceFor(model, u.input + u.cacheRead + u.cacheWrite5m + u.cacheWrite1h);
  if (!p) return null;
  const inputSide = u.input + u.cacheRead * 0.1 + u.cacheWrite5m * 1.25 + u.cacheWrite1h * 2;
  return (inputSide * p.input + u.output * p.output) / 1_000_000;
}
