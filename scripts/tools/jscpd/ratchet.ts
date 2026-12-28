/**
 * The duplication ratchet's rules: one baseline per language, pinned per file
 * pair.
 *
 * A single global threshold is fungible: new copy-paste in one package hides
 * behind deletions in another. Here every clone pair is pinned to the SORTED
 * pair of repo-relative file paths, so moving lines inside a file changes
 * nothing. A brand-new pair, more clones for an existing pair, or a larger
 * clone fails with the offending file:line ranges. Fewer clones than the
 * baseline also fails, so the headroom cannot be spent later.
 */

import path from "node:path";
import { z } from "zod";

const LocSchema = z.object({ line: z.number(), column: z.number() });
const FileRefSchema = z.object({
  name: z.string(),
  startLoc: LocSchema,
  endLoc: LocSchema,
});
const DuplicateSchema = z.object({
  tokens: z.number().int().nonnegative(),
  firstFile: FileRefSchema,
  secondFile: FileRefSchema,
});
const ReportSchema = z.object({ duplicates: z.array(DuplicateSchema) });

/**
 * Per-pair budget. `clones` alone is not enough: a pair whose single clone
 * grows from 70 to 700 tokens keeps count 1 and would slip through. Tokens
 * are jscpd's own size measure, so this ratchets the thing that actually
 * matters — how much duplicated code exists — not just how many fragments.
 */
const PairBudgetSchema = z.object({
  clones: z.number().int().positive(),
  tokens: z.number().int().nonnegative(),
});
type PairBudget = z.infer<typeof PairBudgetSchema>;

export const BaselineSchema = z.object({
  pairs: z.record(z.string(), PairBudgetSchema),
});
export type Baseline = z.infer<typeof BaselineSchema>;

export type Clone = {
  pair: string;
  tokens: number;
  firstFile: string;
  firstRange: string;
  secondFile: string;
  secondRange: string;
};

type DuplicationTotals = {
  clones: number;
  tokens: number;
};

type BaselineEvaluation = {
  failures: string[];
  baselineTotals: DuplicationTotals;
  currentTotals: DuplicationTotals;
  increasedPairs: string[];
  decreasedPairs: string[];
  likelyReattribution: boolean;
};

/** Baseline key: the two repo-relative paths, sorted, joined with `|`. */
export function pairKey(fileA: string, fileB: string): string {
  return [fileA, fileB].sort((a, b) => a.localeCompare(b)).join("|");
}

export function toRepoRelative(name: string, repoRoot: string): string {
  const ordinaryPath = name.replace(/^[/\\]{2}\?[/\\]/u, "");
  const rel = path.isAbsolute(ordinaryPath)
    ? path.relative(repoRoot, ordinaryPath)
    : ordinaryPath;
  return rel.replaceAll("\\", "/");
}

/** Zod-parse a jscpd JSON report and normalize each clone to repo paths. */
export function parseReport(reportJson: unknown, repoRoot: string): Clone[] {
  const report = ReportSchema.parse(reportJson);
  return report.duplicates.map((duplicate) => {
    const firstFile = toRepoRelative(duplicate.firstFile.name, repoRoot);
    const secondFile = toRepoRelative(duplicate.secondFile.name, repoRoot);
    return {
      pair: pairKey(firstFile, secondFile),
      tokens: duplicate.tokens,
      firstFile,
      firstRange: `${String(duplicate.firstFile.startLoc.line)}-${String(duplicate.firstFile.endLoc.line)}`,
      secondFile,
      secondRange: `${String(duplicate.secondFile.startLoc.line)}-${String(duplicate.secondFile.endLoc.line)}`,
    };
  });
}

/** Aggregate clone count AND duplicated token size per file pair. */
export function countByPair(clones: Clone[]): Map<string, PairBudget> {
  const counts = new Map<string, PairBudget>();
  for (const clone of clones) {
    const existing = counts.get(clone.pair);
    counts.set(clone.pair, {
      clones: (existing?.clones ?? 0) + 1,
      tokens: (existing?.tokens ?? 0) + clone.tokens,
    });
  }
  return counts;
}

/** Sum repository-wide clone and token totals across a pair budget map. */
function sumBudgets(budgets: Iterable<PairBudget>): DuplicationTotals {
  let clones = 0;
  let tokens = 0;
  for (const budget of budgets) {
    clones += budget.clones;
    tokens += budget.tokens;
  }
  return { clones, tokens };
}

/** Rebuild the committed baseline object from the current scan. */
export function buildBaseline(clones: Clone[]): Baseline {
  const counts = countByPair(clones);
  const pairs: Record<string, PairBudget> = {};
  for (const key of [...counts.keys()].sort((a, b) => a.localeCompare(b))) {
    const budget = counts.get(key);
    if (budget === undefined) {
      throw new Error(`missing budget for pair ${key}`);
    }
    pairs[key] = budget;
  }
  return { pairs };
}

function describeClones(clones: Clone[], pair: string): string[] {
  return clones
    .filter((clone) => clone.pair === pair)
    .map(
      (clone) =>
        `    ${clone.firstFile}:${clone.firstRange} <-> ${clone.secondFile}:${clone.secondRange}`,
    );
}

function formatSignedDelta(delta: number): string {
  return delta >= 0 ? `+${String(delta)}` : String(delta);
}

function collectIncreasedPairFailures(
  clones: Clone[],
  current: Map<string, PairBudget>,
  baseline: Baseline,
): { failures: string[]; increasedPairs: string[] } {
  const failures: string[] = [];
  const increasedPairs: string[] = [];
  const sortedPairs = [...current.keys()].sort((a, b) => a.localeCompare(b));

  for (const pair of sortedPairs) {
    const budget = current.get(pair);
    if (budget === undefined) {
      throw new Error(`missing budget for pair ${pair}`);
    }
    const allowed = baseline.pairs[pair];
    const names = pair.replaceAll("|", " and ");
    if (allowed === undefined) {
      increasedPairs.push(pair);
      failures.push(
        `FAIL: new duplication between ${names} (${String(budget.clones)} clone${budget.clones === 1 ? "" : "s"}, ${String(budget.tokens)} tokens):`,
        ...describeClones(clones, pair),
      );
    } else if (budget.clones > allowed.clones) {
      increasedPairs.push(pair);
      failures.push(
        `FAIL: duplication increased for ${names} (${String(budget.clones)} > ${String(allowed.clones)} clones allowed):`,
        ...describeClones(clones, pair),
      );
    } else if (budget.tokens > allowed.tokens) {
      increasedPairs.push(pair);
      failures.push(
        `FAIL: duplicated size grew for ${names} (${String(budget.tokens)} > ${String(allowed.tokens)} tokens allowed):`,
        ...describeClones(clones, pair),
      );
    }
  }

  return { failures, increasedPairs };
}

function findDecreasedPairs(
  current: Map<string, PairBudget>,
  baseline: Baseline,
): string[] {
  const decreasedPairs: string[] = [];
  for (const [pair, allowed] of Object.entries(baseline.pairs)) {
    const budget = current.get(pair);
    const clones_ = budget?.clones ?? 0;
    const tokens = budget?.tokens ?? 0;
    if (clones_ < allowed.clones || tokens < allowed.tokens) {
      decreasedPairs.push(pair);
    }
  }
  return decreasedPairs;
}

function formatDecreasedPairFailures(
  current: Map<string, PairBudget>,
  baseline: Baseline,
  likelyReattribution: boolean,
  baselineFile: string,
): string[] {
  const failures: string[] = [];
  const action = likelyReattribution
    ? `update the drifted pair's \`clones\` and \`tokens\` entries in ${baselineFile}`
    : "run `bun run jscpd --update` to tighten the baseline";

  for (const [pair, allowed] of Object.entries(baseline.pairs)) {
    const budget = current.get(pair);
    const clones_ = budget?.clones ?? 0;
    const tokens = budget?.tokens ?? 0;
    if (clones_ < allowed.clones) {
      failures.push(
        `FAIL: ${pair} has ${String(clones_)} clone${clones_ === 1 ? "" : "s"} (${String(tokens)} tokens) but ${String(allowed.clones)} allowed (${String(allowed.tokens)} tokens) — ${action}`,
      );
    } else if (tokens < allowed.tokens) {
      failures.push(
        `FAIL: ${pair} has ${String(tokens)} duplicated tokens but ${String(allowed.tokens)} allowed — ${action}`,
      );
    }
  }

  return failures;
}

/**
 * Evaluate the current scan against the baseline, computing language-wide
 * clone/token deltas and detecting zero-net clone re-attribution across pairs.
 */
export function evaluateBaseline(
  clones: Clone[],
  baseline: Baseline,
  baselineFile: string,
): BaselineEvaluation {
  const current = countByPair(clones);
  const baselineTotals = sumBudgets(Object.values(baseline.pairs));
  const currentTotals = sumBudgets(current.values());
  const { failures: increasedFailures, increasedPairs } =
    collectIncreasedPairFailures(clones, current, baseline);
  const decreasedPairs = findDecreasedPairs(current, baseline);
  const likelyReattribution =
    increasedPairs.length > 0 &&
    decreasedPairs.length > 0 &&
    currentTotals.clones <= baselineTotals.clones &&
    currentTotals.tokens <= baselineTotals.tokens;

  const decreasedFailures = formatDecreasedPairFailures(
    current,
    baseline,
    likelyReattribution,
    baselineFile,
  );
  const failures = [...increasedFailures, ...decreasedFailures];

  if (failures.length > 0) {
    const cloneDelta = formatSignedDelta(
      currentTotals.clones - baselineTotals.clones,
    );
    const tokenDelta = formatSignedDelta(
      currentTotals.tokens - baselineTotals.tokens,
    );
    failures.push(
      `Language totals: ${String(currentTotals.clones)} clones (${cloneDelta} vs baseline ${String(baselineTotals.clones)}), ${String(currentTotals.tokens)} tokens (${tokenDelta} vs baseline ${String(baselineTotals.tokens)}).`,
    );
    if (likelyReattribution) {
      failures.push(
        `Likely clone re-attribution (paired increases and decreases with no net duplication increase): update the drifted pair entries (\`clones\` and \`tokens\` together) in ${baselineFile} rather than extracting unrelated files or regenerating the entire baseline.`,
      );
    }
  }

  return {
    failures,
    baselineTotals,
    currentTotals,
    increasedPairs,
    decreasedPairs,
    likelyReattribution,
  };
}

/**
 * The baseline `--update` may write, or the reasons it may not. An update only
 * tightens: a pair that is new or grew is refused unless `allowNewClones` says
 * the added duplication is deliberate.
 */
export function planUpdate(
  clones: Clone[],
  baseline: Baseline,
  allowNewClones: boolean,
): { baseline: Baseline; refusals: string[] } {
  const { failures } = collectIncreasedPairFailures(
    clones,
    countByPair(clones),
    baseline,
  );
  return {
    baseline: buildBaseline(clones),
    refusals: allowNewClones ? [] : failures,
  };
}
