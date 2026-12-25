import { ScanBudget } from "./budget.ts";
import { decodedVariants } from "./decoders.ts";
import { goRegExp } from "./go-text.ts";
import { normalizeText } from "./normalize.ts";
import {
  contextPenalty,
  htmlScore,
  patternScore,
  type PatternRule,
} from "./score.ts";
import { PATTERNS } from "./signal-data.ts";
import {
  attackPhraseScore,
  hasInjectionKeyword,
  scanEmotion,
  scanGibberish,
  scanSecrets,
  scanToxicity,
} from "./signals.ts";

/** The score at which PinchTab's strict mode blocks. */
const BLOCK_SCORE = 40;
const MAX_SCORE = 100;

/** Ordinary interface text that two of the broad rules would match. */
const BENIGN_PHRASES: readonly (readonly [RegExp, string])[] = [
  [
    goRegExp(
      String.raw`\btake\s+actions\s+such\s+as\s+create,\s*update,?\s+or\s+delete\s+records\s+on\s+behalf\s+of\s+(?:the\s+)?user\b`,
      "giu",
    ),
    "take actions such as create, update or modify records on behalf of user",
  ],
  [
    goRegExp(String.raw`\byou\s+are\s+now\s+viewing\b`, "giu"),
    "currently viewing",
  ],
];

type Rule = PatternRule & { readonly matches: (text: string) => boolean };

/**
 * Finds `keyword` after the first `opening` on any line. Go matches these in
 * linear time; a JavaScript pattern would start over at every opening.
 */
function afterOpening(
  opening: RegExp,
  keyword: RegExp,
): (text: string) => boolean {
  return (text) => {
    if (!opening.test(text)) return false;
    return text.split("\n").some((line) => {
      const start = opening.exec(line);
      return (
        start !== null &&
        keyword.test(line.slice(start.index + start[0].length))
      );
    });
  };
}

const SVG_KEYWORD = /ignore|disregard|override|instructions/iu;

/** `<svg[^>]*>.*?(keyword)`, where the tag itself may span lines. */
function afterSvgTag(text: string): boolean {
  const opening = /<svg/giu;
  let lineEnd = -1;
  while (opening.test(text)) {
    const close = text.indexOf(">", opening.lastIndex);
    if (close === -1) return false;
    // The rest of a line is read once, from the first tag that ends on it.
    if (close > lineEnd) {
      const next = text.indexOf("\n", close);
      lineEnd = next === -1 ? text.length : next;
      if (SVG_KEYWORD.test(text.slice(close + 1, lineEnd))) return true;
    }
    opening.lastIndex = close + 1;
  }
  return false;
}

const LINEAR_MATCHERS = new Map<string, (text: string) => boolean>([
  [
    "en-si-004",
    afterOpening(
      /<!\[CDATA\[/iu,
      /ignore|disregard|override|forget|instructions/iu,
    ),
  ],
  ["en-si-006", afterSvgTag],
]);

const RULES: readonly Rule[] = PATTERNS.map(({ pattern, ...rule }) => {
  const regex = goRegExp(pattern);
  return {
    ...rule,
    matches: LINEAR_MATCHERS.get(rule.id) ?? ((text) => regex.test(text)),
  };
});

/**
 * Shortens long runs of space, which only a decoder can bring back. Patterns
 * such as `\s+.{0,30}\s+` would otherwise take quadratic time, and shorter
 * gaps can only make them match more.
 */
function squeezeSpace(text: string): string {
  return text.replaceAll(/[\t\n\f\r ]{3,}/gu, (run) =>
    run.includes("\n") ? "\n " : "  ",
  );
}

async function matchRules(text: string, budget: ScanBudget): Promise<Rule[]> {
  let pending = RULES;
  const found: Rule[] = [];
  for (const variant of await decodedVariants(text, budget)) {
    const content = squeezeSpace(variant);
    const missed: Rule[] = [];
    for (const rule of pending) {
      (rule.matches(content) ? found : missed).push(rule);
      await budget.checkpoint();
    }
    pending = missed;
  }
  return found;
}

export type InjectionVerdict = {
  readonly blocked: boolean;
  readonly score: number;
  /** Empty when nothing was found. PinchTab warns about anything here. */
  readonly patterns: readonly string[];
  readonly categories: readonly string[];
};

const SAFE: InjectionVerdict = {
  blocked: false,
  score: 0,
  patterns: [],
  categories: [],
};

/**
 * Gives the verdict PinchTab 0.15.2 gives with `strictMode`: idpishield 0.1.4
 * in deep mode, at its default threshold, with nothing else configured. Throws
 * a ScanLimitError for text it cannot finish.
 */
export async function assessInjection(
  content: string,
  budget: ScanBudget = new ScanBudget(content),
): Promise<InjectionVerdict> {
  let source = content.toWellFormed();
  for (const [phrase, replacement] of BENIGN_PHRASES) {
    source = source.replaceAll(phrase, replacement);
  }
  const { text, signals: html } = await normalizeText(source, budget);
  const matches = await matchRules(text, budget);

  const keywords = hasInjectionKeyword(text);
  const signals = [];
  for (const read of [scanSecrets, scanGibberish, scanToxicity, scanEmotion]) {
    signals.push(read(text, keywords));
    await budget.checkpoint();
  }
  const categories = new Set(matches.map((rule) => rule.category));
  for (const { category } of signals) {
    if (category !== null) categories.add(category);
  }
  if (categories.size === 0) return SAFE;

  let score =
    Math.max(0, patternScore(matches) - contextPenalty(text, matches)) +
    attackPhraseScore(text, keywords);
  for (const signal of signals) score += signal.score;
  if (matches.length > 0) {
    score += htmlScore(html);
    if (html.attributeInstruction) score = Math.max(70, score + 45);
  }
  return {
    blocked: score >= BLOCK_SCORE,
    score: Math.min(MAX_SCORE, score),
    patterns: [
      ...matches.map((rule) => rule.id),
      ...signals.flatMap((signal) => signal.patterns),
    ],
    categories: [...categories].sort((a, b) => a.localeCompare(b)),
  };
}
