/**
 * Freshness and shrink-only unreferenced-flag ratchet check for the committed
 * flag-usage index.
 *
 * Regenerates `packages/flags/src/flag-usage.generated.json` in memory with
 * the same code `generate-flag-usage` runs and fails when the committed file
 * differs, naming the keys whose read sites changed and the exact command
 * that refreshes it. Also enforces `flag-usage-unreferenced-baseline.json` so
 * no new unreferenced flag can be introduced and resolved entries must be
 * pruned to shrink the baseline.
 */

import path from "node:path";
import { z } from "zod";

import {
  collectFlagUsageIndex,
  type FlagUsageEntry,
  type FlagUsageIndex,
  FlagUsageIndexSchema,
  OUTPUT_PATH,
  REGENERATE_COMMAND,
  renderFlagUsageIndex,
  REPOSITORY_ROOT,
} from "../generate/flag-usage.ts";

const MAX_REPORTED_LINES = 40;
export const UNREFERENCED_BASELINE_PATH =
  "scripts/checks/flag-usage-unreferenced-baseline.json";

const UnreferencedBaselineSchema = z.strictObject({
  version: z.literal(1),
  unreferenced: z.array(z.string().min(1)),
});

function describeEntry(entry: FlagUsageEntry): string {
  return `${entry.file} (${entry.kind} x${entry.count.toString()})`;
}

function setDifference(
  label: string,
  before: ReadonlySet<string> | ReadonlyMap<string, unknown>,
  after: ReadonlySet<string> | ReadonlyMap<string, unknown>,
): string[] {
  return [
    ...[...after.keys()]
      .filter((id) => !before.has(id))
      .map((id) => `+ ${label}${id}`),
    ...[...before.keys()]
      .filter((id) => !after.has(id))
      .map((id) => `- ${label}${id}`),
  ];
}

/** Human-readable differences between the committed and expected index. */
export function describeFlagUsageDrift(
  committed: FlagUsageIndex,
  expected: FlagUsageIndex,
): string[] {
  const lines: string[] = [];
  const keys = [
    ...new Set([
      ...Object.keys(committed.flags),
      ...Object.keys(expected.flags),
    ]),
  ].toSorted();
  for (const key of keys) {
    const before = new Map(
      (committed.flags[key] ?? []).map((entry) => [
        describeEntry(entry),
        entry,
      ]),
    );
    const after = new Map(
      (expected.flags[key] ?? []).map((entry) => [describeEntry(entry), entry]),
    );
    lines.push(...setDifference(`${key}: `, before, after));
  }
  lines.push(
    ...setDifference(
      "unreferenced: ",
      new Set(committed.unreferenced),
      new Set(expected.unreferenced),
    ),
  );
  return lines;
}

/**
 * Evaluate the shrink-only unreferenced-flag baseline.
 * - `added`: unreferenced flags not in the baseline (must be wired up or removed).
 * - `stale`: baseline entries no longer unreferenced (must be pruned from baseline).
 */
export function evaluateUnreferencedRatchet(
  observedUnreferenced: readonly string[],
  baselineUnreferenced: readonly string[],
): { readonly added: readonly string[]; readonly stale: readonly string[] } {
  const observedSet = new Set(observedUnreferenced);
  const baselineSet = new Set(baselineUnreferenced);
  return {
    added: [...observedSet].filter((key) => !baselineSet.has(key)).toSorted(),
    stale: [...baselineSet].filter((key) => !observedSet.has(key)).toSorted(),
  };
}

async function readCommitted(): Promise<
  { text: string; index: FlagUsageIndex | undefined } | undefined
> {
  const file = Bun.file(path.join(REPOSITORY_ROOT, OUTPUT_PATH));
  if (!(await file.exists())) return undefined;
  const text = await file.text();
  try {
    const parsed = FlagUsageIndexSchema.safeParse(JSON.parse(text));
    return { text, index: parsed.success ? parsed.data : undefined };
  } catch {
    return { text, index: undefined };
  }
}

async function readUnreferencedBaseline(): Promise<readonly string[]> {
  const file = Bun.file(path.join(REPOSITORY_ROOT, UNREFERENCED_BASELINE_PATH));
  if (!(await file.exists())) {
    throw new Error(`${UNREFERENCED_BASELINE_PATH} does not exist`);
  }
  const parsed = UnreferencedBaselineSchema.parse(
    JSON.parse(await file.text()),
  );
  return parsed.unreferenced;
}

async function assertUnreferencedRatchet(
  observedUnreferenced: readonly string[],
): Promise<void> {
  const baseline = await readUnreferencedBaseline();
  const { added, stale } = evaluateUnreferencedRatchet(
    observedUnreferenced,
    baseline,
  );
  if (added.length === 0 && stale.length === 0) return;

  const problems: string[] = [];
  if (added.length > 0) {
    problems.push(
      `New unreferenced feature flag(s) not in ${UNREFERENCED_BASELINE_PATH}: ${added.join(", ")}. Wire them into application code or remove them from the inventory.`,
    );
  }
  if (stale.length > 0) {
    problems.push(
      `Stale entry/entries in ${UNREFERENCED_BASELINE_PATH} (no longer unreferenced): ${stale.join(", ")}. Remove them to shrink the baseline.`,
    );
  }
  for (const problem of problems) console.error(`ERROR: ${problem}`);
  throw new Error(problems.join("\n"));
}

export async function checkFlagUsage(): Promise<void> {
  const expected = await collectFlagUsageIndex();
  const expectedText = await renderFlagUsageIndex(expected);
  const committed = await readCommitted();
  if (committed?.text !== expectedText) {
    let details: string[];
    if (committed === undefined) {
      details = [`${OUTPUT_PATH} does not exist`];
    } else if (committed.index === undefined) {
      details = [`${OUTPUT_PATH} is not a valid version-1 flag-usage index`];
    } else {
      details = describeFlagUsageDrift(committed.index, expected);
      if (details.length === 0) {
        details = ["contents match but formatting differs"];
      }
    }
    const shown = details.slice(0, MAX_REPORTED_LINES);
    const hidden = details.length - shown.length;
    console.error(`ERROR: ${OUTPUT_PATH} is stale.`);
    for (const line of shown) console.error(`  ${line}`);
    if (hidden > 0) console.error(`  … and ${hidden.toString()} more`);
    throw new Error(
      `${OUTPUT_PATH} does not match the code. Regenerate it with: ${REGENERATE_COMMAND}`,
    );
  }

  await assertUnreferencedRatchet(expected.unreferenced);

  console.log(
    `${OUTPUT_PATH} is fresh: ${Object.keys(expected.flags).length.toString()} referenced, ${expected.unreferenced.length.toString()} unreferenced (ratchet ok)`,
  );
}

if (import.meta.main) {
  await checkFlagUsage();
}
