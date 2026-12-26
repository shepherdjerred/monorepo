import {
  META_BRACKETS,
  META_CAVEATS,
  META_QUEUE_LABELS,
  META_SERVING_VERSION,
  META_TIER_LOWER_BOUNDS,
  MetaBracketSchema,
  MetaManifestSchema,
  tierFilePath,
  TierFileSchema,
  type MetaContext,
  type MetaManifest,
  type MetaThresholds,
  type TierEntry,
  type TierFile,
} from "@scout-for-lol/data/meta/meta-serving.ts";

/**
 * The tier files and the manifest of the serving JSON, from slices that
 * `meta-assemble.ts` has already filtered and graded. Pure, no I/O.
 */

/** `15.10` after `15.9`: patches compare as numbers, not strings. */
export function comparePatches(left: string, right: string): number {
  const [leftMajor = 0, leftMinor = 0] = left.split(".").map(Number);
  const [rightMajor = 0, rightMinor = 0] = right.split(".").map(Number);
  return leftMajor - rightMajor || leftMinor - rightMinor;
}

export function queueLabel(queueId: number): string {
  return META_QUEUE_LABELS[queueId] ?? queueId.toString();
}

export function assembleTiers(
  tierEntries: ReadonlyMap<string, TierEntry[]>,
  matches: ReadonlyMap<string, number>,
  buildId: string,
): Map<string, TierFile> {
  const gradeOrder = META_TIER_LOWER_BOUNDS.map(([grade]) => grade);
  const tiers = new Map<string, TierFile>();
  for (const [stratum, entries] of tierEntries) {
    const [patch = "", queueId = "", bracket = ""] = stratum.split("|");
    const context: MetaContext = {
      patch,
      queueId: Number(queueId),
      queue: queueLabel(Number(queueId)),
      bracket: MetaBracketSchema.parse(bracket),
    };
    tiers.set(
      tierFilePath(context),
      TierFileSchema.parse({
        schemaVersion: META_SERVING_VERSION,
        buildId,
        context,
        sample: { matches: matches.get(stratum) ?? 0 },
        gradeLowerBounds: Object.fromEntries(META_TIER_LOWER_BOUNDS),
        entries: entries.toSorted(
          (left, right) =>
            gradeOrder.indexOf(left.tier) - gradeOrder.indexOf(right.tier) ||
            right.winRate.lower - left.winRate.lower ||
            left.championId - right.championId ||
            left.role.localeCompare(right.role),
        ),
      }),
    );
  }
  return tiers;
}

/** The first and last ingest day with lane data, and how many there are. */
function laneWindow(laneDays: readonly string[]): MetaManifest["lane"] {
  const sorted = laneDays.toSorted();
  const firstDay = sorted.at(0);
  const lastDay = sorted.at(-1);
  return firstDay === undefined || lastDay === undefined
    ? null
    : { firstDay, lastDay, days: sorted.length };
}

export function assembleManifest(input: {
  tiers: ReadonlyMap<string, TierFile>;
  champions: MetaManifest["champions"];
  days: readonly string[];
  laneDays: readonly string[];
  buildId: string;
  now: Date;
  thresholds: MetaThresholds;
}): MetaManifest {
  const summaries = [...input.tiers.values()]
    .map((file) => ({
      ...file.context,
      matches: file.sample.matches,
      entries: file.entries.length,
      path: tierFilePath(file.context),
    }))
    .toSorted(
      (left, right) =>
        comparePatches(right.patch, left.patch) ||
        left.queueId - right.queueId ||
        META_BRACKETS.indexOf(left.bracket) -
          META_BRACKETS.indexOf(right.bracket),
    );
  const defaultTier = summaries
    .filter((tier) => tier.bracket === "all")
    .toSorted(
      (left, right) =>
        comparePatches(right.patch, left.patch) || right.matches - left.matches,
    )
    .at(0);
  const firstDay = input.days.at(0);
  const lastDay = input.days.at(-1);
  if (firstDay === undefined || lastDay === undefined) {
    throw new Error("A roll-up needs at least one ingest day");
  }
  return MetaManifestSchema.parse({
    schemaVersion: META_SERVING_VERSION,
    buildId: input.buildId,
    generatedAt: input.now.toISOString(),
    source: { firstDay, lastDay, days: input.days.length },
    thresholds: input.thresholds,
    lane: laneWindow(input.laneDays),
    defaults:
      defaultTier === undefined
        ? null
        : {
            patch: defaultTier.patch,
            queueId: defaultTier.queueId,
            bracket: defaultTier.bracket,
          },
    patches: [...new Set(summaries.map((tier) => tier.patch))],
    queues: [...new Set(summaries.map((tier) => tier.queueId))]
      .toSorted((left, right) => left - right)
      .map((id) => ({ id, label: queueLabel(id) })),
    brackets: META_BRACKETS.filter((bracket) =>
      summaries.some((tier) => tier.bracket === bracket),
    ),
    champions: input.champions,
    tiers: summaries,
    caveats: META_CAVEATS,
  });
}
