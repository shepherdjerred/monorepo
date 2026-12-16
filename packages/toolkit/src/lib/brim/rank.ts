import { z } from "zod";
import { COCOA_EPOCH_OFFSET_SECONDS, cocoaToMs } from "#lib/brim/cache.ts";
import type { UsageSnapshot, UsageWindow } from "#lib/brim/cache.ts";
import {
  computePace,
  windowKind,
  windowUsedPercent,
  type PaceStatus,
} from "#lib/brim/pace.ts";
import {
  evaluateMultiPool,
  formatMultiPoolEntry,
  paceRank,
  type QuotaPool,
} from "#lib/brim/pools.ts";
import { resolveBrimProvider } from "#lib/brim/takeover/providers.ts";

const StaleDetailSchema = z.object({ reason: z.string().min(1) });

/** Canonical provider order, mirroring Brim's `ProviderID.allCases`. */
export const PROVIDER_ORDER: readonly string[] = [
  "claude-code",
  "codex",
  "antigravity",
  "cursor",
  "grok",
  "kimi",
  "muse",
];

const DISPLAY_NAMES: Record<string, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  antigravity: "Google Antigravity",
  cursor: "Cursor",
  grok: "Grok",
  kimi: "Kimi Code",
  muse: "Meta Muse",
};

const UNAVAILABLE_DEFAULTS = {
  available: false,
  budgetUsed: null,
  budgetKind: null,
  pace: null,
  budgetResetsIn: null,
  fallbackWindow: null,
} as const;

/** A known provider with no quota data, unavailable for `reason`. */
function withoutData(provider: string, reason: string): RankedEntry {
  return {
    ...UNAVAILABLE_DEFAULTS,
    provider,
    displayName: displayName(provider),
    accountLabel: null,
    planName: null,
    planMonthlyCostUSD: null,
    priority: null,
    reason,
    fiveHourUsed: null,
    snapshotAge: null,
  };
}

/**
 * Every known provider as unavailable with one reason: the result when there is
 * no quota data at all, so an explicit `--provider` still resolves by name.
 */
export function withoutQuotaData(reason: string): RankResult {
  return {
    ranked: [],
    other: [],
    unavailable: PROVIDER_ORDER.map((provider) =>
      withoutData(provider, reason),
    ),
  };
}

/**
 * Adds each known provider the cache has no snapshot for (Brim saves only
 * successful fetches, so a provider never signed in is absent) as unavailable,
 * so it can still be started by name and offered by pickers.
 */
export function withKnownProviders(result: RankResult): RankResult {
  const present = new Set(
    [...result.ranked, ...result.other, ...result.unavailable].map(
      (entry) => entry.provider,
    ),
  );
  return {
    ...result,
    unavailable: [
      ...result.unavailable,
      ...PROVIDER_ORDER.filter((provider) => !present.has(provider)).map(
        (provider) =>
          withoutData(provider, "no Brim snapshot for this provider"),
      ),
    ],
  };
}

export function displayName(provider: string): string {
  return DISPLAY_NAMES[provider] ?? provider;
}

/** The quota budget a ranking entry is ordered by. */
export type BudgetKind = "weekly" | "monthly";

export type RankedEntry = {
  readonly provider: string;
  readonly displayName: string;
  readonly accountLabel: string | null;
  /** The plan as the provider reports it (e.g. "Max 20x"), or null when unknown. */
  readonly planName: string | null;
  /** The provider's own monthly price, when it reports one (Cursor). */
  readonly planMonthlyCostUSD: number | null;
  /** Optional gateway priority (lower values rank first). */
  readonly priority?: number | null;
  readonly available: boolean;
  /** Non-null when `available` is false. */
  readonly reason: string | null;
  readonly fiveHourUsed: number | null;
  /**
   * Weekly/monthly window used for ranking, or null for `other` entries.
   * For multi-pool providers (e.g. Antigravity 1P Gemini vs 3P Claude/GPT),
   * reflects the best available pool and `pools` carries all pools.
   */
  readonly budgetUsed: number | null;
  readonly budgetKind: BudgetKind | null;
  readonly pace: PaceStatus | null;
  /** Human countdown to the budget reset, or null when unknown. */
  readonly budgetResetsIn: string | null;
  /**
   * Best remaining window for entries with no weekly/monthly budget
   * (e.g. Kimi's shared usage), as `[label, usedPercent]`.
   */
  readonly fallbackWindow: readonly [string, number] | null;
  /** Human age of the snapshot, or null when unknown. */
  readonly snapshotAge: string | null;
  /** All windows from a current snapshot, including ones excluded from ranking. */
  readonly quotaWindows?: readonly {
    readonly id: string;
    readonly label: string;
    readonly usedPercent: number | null;
    /** Epoch milliseconds. */
    readonly resetsAt: number | null;
  }[];
  /** Per-pool breakdown for multi-pool `modelScoped` providers. */
  readonly pools?: readonly QuotaPool[];
};

export type RankResult = {
  /** Providers with a weekly/monthly budget, least consumption first. */
  readonly ranked: readonly RankedEntry[];
  /** Available providers with neither budget; shown with their best window. */
  readonly other: readonly RankedEntry[];
  readonly unavailable: readonly RankedEntry[];
};

export type RankOptions = {
  /** Minimum 5-hour *remaining* percent to stay available. Default 10. */
  readonly minFiveHourRemaining?: number;
  /** Millis since the Unix epoch. Defaults to now. */
  readonly nowMs?: number;
};

/** Mirrors `UsageWindow.isWeekly`: exact weekly kinds plus weekly labels. */
export function isWeeklyWindow(window: UsageWindow): boolean {
  return (
    windowKind(window) === "weekly" ||
    window.label.toLowerCase().includes("weekly")
  );
}

export function isMonthlyWindow(window: UsageWindow): boolean {
  return (
    windowKind(window) === "monthly" ||
    window.label.toLowerCase().includes("monthly")
  );
}

/**
 * The 5-hour gate window: Brim labels these exactly `5-hour` (Claude, Kimi,
 * Muse) or `<model> 5-hour` (Antigravity's per-model buckets).
 */
export function isFiveHourWindow(window: UsageWindow): boolean {
  return window.label.toLowerCase().includes("5-hour");
}

/** Display rounding for provider percentages (86.4155 -> "86.4%"). */
export function formatPercent(used: number): string {
  return `${String(Math.round(used * 10) / 10)}%`;
}

/** Port of Brim's `QuotaTimeFormatter.compactCountdown`. */
export function countdown(fromSeconds: number, toSeconds: number): string {
  const seconds = Math.floor(toSeconds - fromSeconds);
  if (!Number.isFinite(seconds) || seconds <= 0) return "now";
  if (seconds > 1e12) return "unknown";
  if (seconds < 60) return "<1m";
  const totalMinutes = Math.floor(seconds / 60);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0)
    return hours > 0
      ? `${String(days)}d ${String(hours)}h`
      : `${String(days)}d`;
  if (hours > 0)
    return minutes > 0
      ? `${String(hours)}h ${String(minutes)}m`
      : `${String(hours)}h`;
  return `${String(minutes)}m`;
}

/** Port of Brim's `QuotaTimeFormatter.refreshAge`. */
export function ageString(sinceMs: number, nowMs: number): string {
  const seconds = Math.max(0, Math.floor((nowMs - sinceMs) / 1000));
  if (!Number.isFinite(seconds)) return "unknown age";
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${String(seconds)}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${String(minutes)}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24
    ? `${String(hours)}h ago`
    : `${String(Math.floor(hours / 24))}d ago`;
}

function providerOrderIndex(provider: string): number {
  const index = PROVIDER_ORDER.indexOf(provider);
  return index === -1 ? PROVIDER_ORDER.length : index;
}

function freshnessKey(snapshot: UsageSnapshot): string {
  if (snapshot.freshness === undefined) return "current";
  const keys = Object.keys(snapshot.freshness);
  const first = keys[0];
  return first ?? "current";
}

function staleReason(snapshot: UsageSnapshot): string {
  const freshness = snapshot.freshness;
  if (freshness === undefined) return "unknown reason";
  const parsed = StaleDetailSchema.safeParse(freshness["stale"]);
  return parsed.success ? parsed.data.reason : "unknown reason";
}

type RankContext = {
  readonly minFiveHourRemaining: number;
  readonly nowMs: number;
  readonly nowCocoa: number;
};

type ClassifiedEntry = {
  readonly bucket: "ranked" | "other" | "unavailable";
  readonly entry: RankedEntry;
};

function tightestFiveHourUsed(windows: readonly UsageWindow[]): number | null {
  let tightest: number | null = null;
  for (const window of windows) {
    const used = isFiveHourWindow(window) ? windowUsedPercent(window) : null;
    if (used !== null && (tightest === null || used > tightest)) {
      tightest = used;
    }
  }
  return tightest;
}

function isBudgetWindow(window: UsageWindow): boolean {
  return isWeeklyWindow(window) || isMonthlyWindow(window);
}

function budgetKindOf(window: UsageWindow): BudgetKind {
  return isWeeklyWindow(window) ? "weekly" : "monthly";
}

function leastUsed(
  windows: readonly UsageWindow[],
): { window: UsageWindow; used: number } | null {
  let best: UsageWindow | null = null;
  let bestUsed = 0;
  for (const window of windows) {
    const used = windowUsedPercent(window) ?? 0;
    if (best === null || used < bestUsed) {
      best = window;
      bestUsed = used;
    }
  }
  return best === null ? null : { window: best, used: bestUsed };
}

/** Most-consumed window: the safe ranking basis for multi-pool providers. */
function tightestUsed(
  windows: readonly UsageWindow[],
): { window: UsageWindow; used: number } | null {
  let tightest: UsageWindow | null = null;
  let tightestUsedValue = 0;
  for (const window of windows) {
    const used = windowUsedPercent(window) ?? 0;
    if (tightest === null || used > tightestUsedValue) {
      tightest = window;
      tightestUsedValue = used;
    }
  }
  return tightest === null
    ? null
    : { window: tightest, used: tightestUsedValue };
}

function paceForBudget(
  candidates: readonly UsageWindow[],
  kind: BudgetKind,
  nowCocoa: number,
): PaceStatus | null {
  const exact = candidates.filter((window) => windowKind(window) === kind);
  const target = tightestUsed(exact) ?? tightestUsed(candidates);
  return target === null ? null : computePace(target.window, nowCocoa);
}

function classifySnapshot(
  snapshot: UsageSnapshot,
  context: RankContext,
): ClassifiedEntry {
  const snapshotMs = cocoaToMs(snapshot.sourceTimestamp);
  const current = freshnessKey(snapshot) === "current";
  const snapshotAge = Number.isFinite(snapshotMs)
    ? ageString(snapshotMs, context.nowMs)
    : null;
  const base = {
    provider: snapshot.provider,
    displayName: displayName(snapshot.provider),
    accountLabel: snapshot.accountLabel ?? null,
    planName: snapshot.plan?.name ?? null,
    planMonthlyCostUSD: snapshot.plan?.monthlyCostUSD ?? null,
    priority: snapshot.priority ?? null,
    snapshotAge,
    ...(current
      ? {
          quotaWindows: snapshot.windows.map((window) => ({
            id: window.id,
            label: window.label,
            usedPercent: windowUsedPercent(window),
            resetsAt: window.resetAt == null ? null : cocoaToMs(window.resetAt),
          })),
        }
      : {}),
  };
  const unavailable = (
    reason: string,
    fiveHourUsed: number | null = null,
  ): ClassifiedEntry => ({
    bucket: "unavailable",
    entry: { ...base, ...UNAVAILABLE_DEFAULTS, reason, fiveHourUsed },
  });

  if (!current) {
    return unavailable(`stale: ${staleReason(snapshot)}`);
  }

  const usable = snapshot.windows.filter(
    (window) => windowUsedPercent(window) !== null,
  );
  const multi = evaluateMultiPool(usable, {
    isWeekly: isWeeklyWindow,
    isMonthly: isMonthlyWindow,
    isFiveHour: isFiveHourWindow,
    formatPercent,
    countdown,
    minFiveHourRemaining: context.minFiveHourRemaining,
    nowCocoa: context.nowCocoa,
  });
  if (multi !== null) return formatMultiPoolEntry(base, multi);
  const fiveHourUsed = tightestFiveHourUsed(usable);
  if (fiveHourUsed !== null) {
    const fiveHourRemaining = 100 - fiveHourUsed;
    if (fiveHourRemaining < context.minFiveHourRemaining) {
      return unavailable(
        `5-hour exhausted (${formatPercent(fiveHourUsed)} used)`,
        fiveHourUsed,
      );
    }
  }

  const candidates = usable.filter((window) => isBudgetWindow(window));
  if (candidates.length === 0) {
    const fallback = leastUsed(
      usable.filter((window) => !isFiveHourWindow(window)),
    );
    // No weekly/monthly budget and no other usable window: there is no
    // quota evidence to rank or spawn on, so the provider is unavailable
    // rather than selectable with a null window.
    if (fallback === null) {
      return unavailable("no usable usage window", fiveHourUsed);
    }
    return {
      bucket: "other",
      entry: {
        ...base,
        available: true,
        reason: null,
        fiveHourUsed,
        budgetUsed: null,
        budgetKind: null,
        pace: null,
        budgetResetsIn: null,
        fallbackWindow: [fallback.window.label, fallback.used],
      },
    };
  }
  const best = tightestUsed(candidates);
  if (best === null) {
    return unavailable("no usable budget window", fiveHourUsed);
  }
  const kind = budgetKindOf(best.window);
  const resetAt = best.window.resetAt;
  return {
    bucket: "ranked",
    entry: {
      ...base,
      available: true,
      reason: null,
      fiveHourUsed,
      budgetUsed: best.used,
      budgetKind: kind,
      pace: paceForBudget(candidates, kind, context.nowCocoa),
      budgetResetsIn:
        resetAt === null || resetAt === undefined
          ? null
          : countdown(context.nowCocoa, resetAt),
      fallbackWindow: null,
    },
  };
}

function orderedProviders(
  byProvider: ReadonlyMap<string, UsageSnapshot>,
): string[] {
  const known = PROVIDER_ORDER.filter((provider) => byProvider.has(provider));
  const extra = [...byProvider.keys()].filter(
    (provider) => !PROVIDER_ORDER.includes(provider),
  );
  return [...known, ...extra];
}

function compareRanked(a: RankedEntry, b: RankedEntry): number {
  const prioA = a.priority ?? Number.POSITIVE_INFINITY;
  const prioB = b.priority ?? Number.POSITIVE_INFINITY;
  if (prioA !== prioB) return prioA - prioB;
  const usedA = a.budgetUsed ?? 100;
  const usedB = b.budgetUsed ?? 100;
  if (usedA !== usedB) return usedA - usedB;
  if (paceRank(a.pace) !== paceRank(b.pace))
    return paceRank(a.pace) - paceRank(b.pace);
  // A missing 5-hour window means no short-window constraint: treat it
  // as full headroom rather than penalizing providers like Codex.
  const fiveA = a.fiveHourUsed === null ? 100 : 100 - a.fiveHourUsed;
  const fiveB = b.fiveHourUsed === null ? 100 : 100 - b.fiveHourUsed;
  return fiveA === fiveB
    ? providerOrderIndex(a.provider) - providerOrderIndex(b.provider)
    : fiveB - fiveA;
}

function byProviderOrder(a: RankedEntry, b: RankedEntry): number {
  return providerOrderIndex(a.provider) - providerOrderIndex(b.provider);
}

/**
 * Moves matching providers from `ranked`/`other` into `unavailable` with
 * `reason` (default `"excluded"`). Accepts canonical Brim provider IDs as well
 * as CLI/Herdr aliases.
 */
export function excludeProviders(
  result: RankResult,
  excluded: readonly string[],
  reason = "excluded",
): RankResult {
  const excludedSet = new Set(
    excluded
      .map((item) => resolveBrimProvider(item) ?? item.trim().toLowerCase())
      .filter((item) => item.length > 0),
  );
  if (excludedSet.size === 0) {
    return result;
  }
  const moved: RankedEntry[] = [];
  const keepOrExclude = (entries: readonly RankedEntry[]): RankedEntry[] => {
    const kept: RankedEntry[] = [];
    for (const entry of entries) {
      if (excludedSet.has(entry.provider.toLowerCase())) {
        moved.push({ ...entry, ...UNAVAILABLE_DEFAULTS, reason });
      } else {
        kept.push(entry);
      }
    }
    return kept;
  };
  const ranked = keepOrExclude(result.ranked);
  const other = keepOrExclude(result.other);
  if (moved.length === 0) {
    return result;
  }
  const unavailable = [...result.unavailable, ...moved].sort(byProviderOrder);
  return { ranked, other, unavailable };
}

export function rankSnapshots(
  snapshots: readonly UsageSnapshot[],
  options: RankOptions = {},
): RankResult {
  const context: RankContext = {
    minFiveHourRemaining: options.minFiveHourRemaining ?? 10,
    nowMs: options.nowMs ?? Date.now(),
    nowCocoa: (options.nowMs ?? Date.now()) / 1000 - COCOA_EPOCH_OFFSET_SECONDS,
  };

  const byProvider = new Map<string, UsageSnapshot>();
  for (const snapshot of snapshots) {
    if (!byProvider.has(snapshot.provider)) {
      byProvider.set(snapshot.provider, snapshot);
    }
  }

  const ranked: RankedEntry[] = [];
  const other: RankedEntry[] = [];
  const unavailable: RankedEntry[] = [];
  for (const provider of orderedProviders(byProvider)) {
    const snapshot = byProvider.get(provider);
    if (snapshot === undefined) continue;
    const classified = classifySnapshot(snapshot, context);
    if (classified.bucket === "ranked") ranked.push(classified.entry);
    else if (classified.bucket === "other") other.push(classified.entry);
    else unavailable.push(classified.entry);
  }

  ranked.sort(compareRanked);
  other.sort(byProviderOrder);
  unavailable.sort(byProviderOrder);

  return { ranked, other, unavailable };
}
