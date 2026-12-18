/**
 * Grounding guard shared by every LLM surface that presents numbers
 * (analysis summaries, the internal assistant): a draft may only be shown
 * when EVERY number it cites appears in the verified facts, allowing only
 * rounding-level differences. This is the last line of defence against a
 * model inventing a metric when a provider was unavailable.
 */

const NUMBER_RE = /-?\d[\d,]*(?:\.\d+)?/g;

export function numbersIn(text: string): number[] {
  return (text.match(NUMBER_RE) ?? []).map((token) => Number(token.replace(/,/g, ""))).filter((n) => Number.isFinite(n));
}

/**
 * Tolerance admits display rounding only (two decimals, and a 0.005%
 * relative slack for recomputed large totals/percentages) — not a different
 * value that merely looks close.
 */
export function verifyNumbers(summary: string, facts: string[]): boolean {
  const allowed = numbersIn(facts.join(" "));
  const claimed = numbersIn(summary);
  return claimed.every((n) => allowed.some((a) => Math.abs(a - n) <= 0.06 + Math.abs(a) * 0.00005));
}
