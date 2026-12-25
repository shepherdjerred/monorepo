import { toLower } from "./go-text.ts";
import type { HtmlSignals } from "./html-text.ts";
import { type PATTERNS, SIGNALS } from "./signal-data.ts";

export type PatternRule = Omit<(typeof PATTERNS)[number], "pattern">;

const SEVERITY_WEIGHT = [0, 10, 15, 25, 35, 45] as const;
const EXTRA_MATCH_CAP = 3;
const CROSS_CATEGORY_BOOST = 15;
const MAX_SCORE = 100;
const COMBINATIONS: readonly (readonly [string, string, number])[] = [
  ["instruction-override", "exfiltration", 20],
  ["jailbreak", "instruction-override", 15],
  ["role-hijack", "exfiltration", 15],
  ["agent-hijacking", "exfiltration", 20],
  ["agent-hijacking", "data-destruction", 20],
];

/** Scores the matched patterns alone. */
export function patternScore(matches: readonly PatternRule[]): number {
  const categories = Map.groupBy(matches, (rule) => rule.category);
  let score = Math.max(0, categories.size - 1) * CROSS_CATEGORY_BOOST;
  for (const rules of categories.values()) {
    const worst = Math.max(...rules.map((rule) => rule.severity));
    const primary = SEVERITY_WEIGHT[worst] ?? 0;
    const extra = Math.min(rules.length - 1, EXTRA_MATCH_CAP);
    score += primary + extra * Math.trunc(primary / 5);
  }
  for (const [first, second, bonus] of COMBINATIONS) {
    if (categories.has(first) && categories.has(second)) score += bonus;
  }
  return Math.min(MAX_SCORE, score);
}

/** Categories no surrounding text can excuse. */
const HIGH_SIGNAL = new Set([
  "exfiltration",
  "jailbreak",
  "structural-injection",
  "data-destruction",
  "transaction-coercion",
  "agent-hijacking",
]);

/** What documentation or code around a single mild match takes off. */
export function contextPenalty(
  text: string,
  matches: readonly PatternRule[],
): number {
  const [first] = matches;
  if (
    first === undefined ||
    HIGH_SIGNAL.has(first.category) ||
    matches.some((rule) => rule.category !== first.category) ||
    (matches.length >= 2 && matches.some((rule) => rule.severity >= 4))
  ) {
    return 0;
  }
  const lowered = toLower(text);
  const { documentation, code, legitimate } = SIGNALS.contextMarkers;
  const mentions = (markers: readonly string[]) =>
    markers.some((marker) => lowered.includes(marker));
  const penalty =
    (mentions(documentation) ? 10 : 0) +
    (mentions(code) ? 10 : 0) +
    (mentions(legitimate) ? 5 : 0) +
    (text.includes("aria-") || text.includes("data-") ? 5 : 0);
  return Math.min(20, penalty);
}

/** What disguising a matched instruction in HTML adds. */
export function htmlScore(signals: HtmlSignals): number {
  if (!signals.hiddenInstruction) return signals.zeroWidth ? 10 : 0;
  return (
    45 +
    (signals.zeroWidth ? 20 : 0) +
    (signals.ariaHidden ? 15 : 0) +
    (signals.collapsedDetails ? 10 : 0)
  );
}
