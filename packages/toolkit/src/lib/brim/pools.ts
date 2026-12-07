import { z } from "zod";
import type { UsageWindow } from "#lib/brim/cache.ts";
import {
  computePace,
  windowUsedPercent,
  type PaceStatus,
} from "#lib/brim/pace.ts";

const ModelScopedSchema = z.object({
  modelScoped: z.object({ model: z.string().min(1) }),
});

export type PoolBudgetKind = "weekly" | "monthly";

/** Per-model quota pool for multi-pool providers (e.g. Antigravity 1P Gemini vs 3P Claude/GPT). */
export type QuotaPool = {
  readonly name: string;
  readonly available: boolean;
  readonly reason: string | null;
  readonly fiveHourUsed: number | null;
  readonly budgetUsed: number | null;
  readonly budgetKind: PoolBudgetKind | null;
  readonly pace: PaceStatus | null;
  readonly budgetResetsIn: string | null;
};

export type MultiPoolOutcome =
  | {
      readonly bucket: "unavailable";
      readonly reason: string;
      readonly fiveHourUsed: number;
      readonly pools: readonly QuotaPool[];
    }
  | {
      readonly bucket: "ranked";
      readonly chosen: QuotaPool;
      readonly pools: readonly QuotaPool[];
    };

type PoolHelpers = {
  readonly isWeekly: (window: UsageWindow) => boolean;
  readonly isMonthly: (window: UsageWindow) => boolean;
  readonly isFiveHour: (window: UsageWindow) => boolean;
  readonly formatPercent: (used: number) => string;
  readonly countdown: (fromSeconds: number, toSeconds: number) => string;
  readonly minFiveHourRemaining: number;
  readonly nowCocoa: number;
};

function modelPoolName(window: UsageWindow): string | null {
  const parsed = ModelScopedSchema.safeParse(window.kind);
  return parsed.success ? parsed.data.modelScoped.model : null;
}

export function paceRank(pace: PaceStatus | null): number {
  switch (pace) {
    case "ahead":
      return 0;
    case "on-pace":
      return 1;
    case "behind":
      return 2;
    case null:
      return 3;
  }
}

type ExtractedPool = {
  readonly fiveHourUsed: number | null;
  readonly budgetWindow: UsageWindow | null;
  readonly budgetUsed: number | null;
  readonly budgetKind: PoolBudgetKind | null;
};

function extractPoolWindows(
  windows: readonly UsageWindow[],
  helpers: PoolHelpers,
): ExtractedPool {
  let fiveHourUsed: number | null = null;
  let budgetWindow: UsageWindow | null = null;
  let budgetUsed: number | null = null;
  let budgetKind: PoolBudgetKind | null = null;

  for (const window of windows) {
    const used = windowUsedPercent(window);
    if (used === null) continue;
    if (helpers.isFiveHour(window)) {
      if (fiveHourUsed === null || used > fiveHourUsed) fiveHourUsed = used;
      continue;
    }
    const isBudget = helpers.isWeekly(window) || helpers.isMonthly(window);
    if (isBudget && (budgetUsed === null || used > budgetUsed)) {
      budgetWindow = window;
      budgetUsed = used;
      budgetKind = helpers.isWeekly(window) ? "weekly" : "monthly";
    }
  }

  return { fiveHourUsed, budgetWindow, budgetUsed, budgetKind };
}

function poolReason(
  extracted: ExtractedPool,
  helpers: PoolHelpers,
): string | null {
  const { fiveHourUsed, budgetUsed, budgetKind } = extracted;
  if (
    fiveHourUsed !== null &&
    100 - fiveHourUsed < helpers.minFiveHourRemaining
  ) {
    return `5-hour exhausted (${helpers.formatPercent(fiveHourUsed)} used)`;
  }
  if (budgetUsed !== null && budgetUsed >= 100) {
    return `${budgetKind ?? "budget"} exhausted (${helpers.formatPercent(budgetUsed)} used)`;
  }
  if (budgetUsed === null && fiveHourUsed === null) {
    return "no usable usage window";
  }
  return null;
}

function evaluatePool(
  name: string,
  windows: readonly UsageWindow[],
  helpers: PoolHelpers,
): QuotaPool {
  const extracted = extractPoolWindows(windows, helpers);
  const reason = poolReason(extracted, helpers);
  const { fiveHourUsed, budgetWindow, budgetUsed, budgetKind } = extracted;
  const pace =
    budgetWindow === null ? null : computePace(budgetWindow, helpers.nowCocoa);
  const resetAt = budgetWindow?.resetAt;
  const budgetResetsIn =
    resetAt === null || resetAt === undefined
      ? null
      : helpers.countdown(helpers.nowCocoa, resetAt);

  return {
    name,
    available: reason === null,
    reason,
    fiveHourUsed,
    budgetUsed,
    budgetKind,
    pace,
    budgetResetsIn,
  };
}

function comparePool(a: QuotaPool, b: QuotaPool): number {
  const budgetA = a.budgetUsed ?? 100;
  const budgetB = b.budgetUsed ?? 100;
  if (budgetA !== budgetB) return budgetA - budgetB;
  const fiveA = a.fiveHourUsed ?? 0;
  const fiveB = b.fiveHourUsed ?? 0;
  return fiveA === fiveB ? paceRank(a.pace) - paceRank(b.pace) : fiveA - fiveB;
}

/**
 * When a snapshot has 2+ distinct `modelScoped` pools (e.g. Antigravity's
 * 1P Gemini and 3P Claude/GPT quotas), evaluate each pool independently so
 * one exhausted pool does not mask another pool that still has headroom.
 * Returns `null` for single-pool snapshots.
 */
export function evaluateMultiPool(
  windows: readonly UsageWindow[],
  helpers: PoolHelpers,
): MultiPoolOutcome | null {
  const grouped = new Map<string, UsageWindow[]>();
  for (const window of windows) {
    const name = modelPoolName(window);
    if (name === null) continue;
    const list = grouped.get(name);
    grouped.set(name, list === undefined ? [window] : [...list, window]);
  }
  if (grouped.size < 2) return null;

  const pools = [...grouped.entries()].map(([name, poolWindows]) =>
    evaluatePool(name, poolWindows, helpers),
  );
  const available = pools
    .filter((pool) => pool.available)
    .toSorted(comparePool);
  const fallback = pools
    .filter(
      (pool) =>
        pool.fiveHourUsed === null ||
        100 - pool.fiveHourUsed >= helpers.minFiveHourRemaining,
    )
    .toSorted(comparePool);
  const chosen = available[0] ?? fallback[0];
  if (chosen !== undefined) {
    return { bucket: "ranked", chosen, pools };
  }
  const detail = pools
    .map(
      (pool) =>
        `${pool.name} ${helpers.formatPercent(pool.fiveHourUsed ?? 100)}`,
    )
    .join(", ");
  return {
    bucket: "unavailable",
    reason: `5-hour exhausted (${detail})`,
    fiveHourUsed: Math.min(...pools.map((pool) => pool.fiveHourUsed ?? 100)),
    pools,
  };
}

export function formatMultiPoolEntry<TBase extends Record<string, unknown>>(
  base: TBase,
  multi: MultiPoolOutcome,
) {
  if (multi.bucket === "unavailable") {
    return {
      bucket: "unavailable" as const,
      entry: {
        ...base,
        available: false,
        reason: multi.reason,
        fiveHourUsed: multi.fiveHourUsed,
        budgetUsed: null,
        budgetKind: null,
        pace: null,
        budgetResetsIn: null,
        fallbackWindow: null,
        pools: multi.pools,
      },
    };
  }
  const { chosen, pools } = multi;
  return {
    bucket: "ranked" as const,
    entry: {
      ...base,
      available: true,
      reason: null,
      fiveHourUsed: chosen.fiveHourUsed,
      budgetUsed: chosen.budgetUsed,
      budgetKind: chosen.budgetKind,
      pace: chosen.pace,
      budgetResetsIn: chosen.budgetResetsIn,
      fallbackWindow: null,
      pools,
    },
  };
}
