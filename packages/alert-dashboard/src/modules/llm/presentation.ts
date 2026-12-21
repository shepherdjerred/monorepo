import { Temporal } from "@js-temporal/polyfill";

import {
  ProviderSchema,
  type BillingMode,
  type KillSwitch,
  type ProviderPriority,
  type QuotaSnapshot,
  type QuotaWindow,
} from "./schema.ts";

export const HIGH_UTILIZATION_THRESHOLD = 90;

const PROVIDER_TITLES: ReadonlyMap<string, string> = new Map([
  ["anthropic", "Anthropic"],
  ["openai", "OpenAI"],
  ["google", "Google"],
  ["groq", "Groq"],
  ["xai", "xAI"],
  ["meta", "Meta"],
  ["moonshot", "Moonshot"],
  ["cursor", "Cursor"],
  ["kimi", "Kimi"],
  ["claude", "Claude"],
  ["codex", "Codex"],
  ["agy", "Antigravity"],
  ["grok", "Grok"],
  ["muse", "Muse"],
]);

const HARNESS_TITLES: ReadonlyMap<string, string> = new Map([
  ["claude", "Claude"],
  ["claude-code", "Claude"],
  ["codex", "Codex"],
  ["agy", "AGY"],
  ["antigravity", "AGY"],
  ["grok", "Grok"],
  ["muse", "Muse"],
  ["anthropic", "Claude"],
  ["openai", "Codex"],
  ["google", "AGY"],
  ["xai", "Grok"],
  ["meta", "Muse"],
  ["groq", "Groq"],
  ["moonshot", "Kimi"],
  ["cursor", "Cursor"],
  ["kimi", "Kimi"],
]);

const usdStandardFormatter = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const usdMicroFormatter = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 4,
  maximumFractionDigits: 4,
});

const intFormatter = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 0,
});

export function providerTitle(provider: string): string {
  const known = PROVIDER_TITLES.get(provider.toLowerCase());
  if (known !== undefined) return known;
  return provider
    .split(/[\s_-]+/u)
    .filter((part) => part !== "")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(" ");
}

export type TraceModeFilter = "all" | BillingMode;

export const TRACE_MODE_FILTER_OPTIONS: readonly {
  readonly value: TraceModeFilter;
  readonly label: string;
}[] = [
  { value: "all", label: "All" },
  { value: "api", label: "API" },
  { value: "subscription", label: "Subscription" },
];

export const TRACE_PROVIDER_FILTER_OPTIONS: readonly {
  readonly value: string;
  readonly label: string;
}[] = [
  { value: "all", label: "All providers" },
  ...ProviderSchema.options.map((provider) => ({
    value: provider,
    label: providerTitle(provider),
  })),
];

export function harnessTitle(sourceCli: string, provider?: string): string {
  const byCli = HARNESS_TITLES.get(sourceCli.toLowerCase());
  if (byCli !== undefined) return byCli;
  if (provider !== undefined) {
    const byProvider = HARNESS_TITLES.get(provider.toLowerCase());
    if (byProvider !== undefined) return byProvider;
  }
  return providerTitle(sourceCli);
}

export function billingModeLabel(mode: string): string {
  switch (mode.toLowerCase()) {
    case "api":
      return "API";
    case "subscription":
      return "SUB";
    default:
      return mode.toUpperCase();
  }
}

export function formatUsd(value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  const abs = Math.abs(safe);
  if (abs > 0 && abs < 0.01) {
    return usdMicroFormatter.format(safe);
  }
  return usdStandardFormatter.format(safe);
}

export function formatInt(value: number): string {
  const safe = Number.isFinite(value) ? Math.round(value) : 0;
  return intFormatter.format(safe);
}

export function formatPercent(value: number | null): string {
  if (value === null) return "—";
  if (!Number.isFinite(value)) return "0%";
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded)
    ? `${String(rounded)}%`
    : `${rounded.toFixed(1)}%`;
}

export function formatResetCountdown(
  iso: string | null,
  nowMs: number = Temporal.Now.instant().epochMilliseconds,
): string {
  if (iso === null || iso.trim() === "") return "—";
  let targetMs: number;
  try {
    targetMs = Temporal.Instant.from(iso).epochMilliseconds;
  } catch {
    return "—";
  }
  const diffMs = targetMs - nowMs;
  if (diffMs <= 0) return "Resetting";
  const totalMinutes = Math.floor(diffMs / 60_000);
  if (totalMinutes < 1) return "in <1m";
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) {
    return hours > 0
      ? `in ${String(days)}d ${String(hours)}h`
      : `in ${String(days)}d`;
  }
  if (hours > 0) {
    return minutes > 0
      ? `in ${String(hours)}h ${String(minutes)}m`
      : `in ${String(hours)}h`;
  }
  return `in ${String(minutes)}m`;
}

export function buildPriorityMap(
  priorities: readonly ProviderPriority[],
): ReadonlyMap<string, number> {
  return new Map(priorities.map((entry) => [entry.provider, entry.priority]));
}

export function sortQuotasByPriority(
  quotas: readonly QuotaSnapshot[],
  priorities: readonly ProviderPriority[],
): readonly QuotaSnapshot[] {
  const rankMap = buildPriorityMap(priorities);
  return quotas.toSorted((left, right) => {
    const leftRank = rankMap.get(left.provider) ?? Number.MAX_SAFE_INTEGER;
    const rightRank = rankMap.get(right.provider) ?? Number.MAX_SAFE_INTEGER;
    if (leftRank !== rightRank) {
      return leftRank - rightRank;
    }
    return (
      left.provider.localeCompare(right.provider) ||
      left.account_key.localeCompare(right.account_key)
    );
  });
}

function parseInstantMs(iso: string): number | null {
  try {
    return Temporal.Instant.from(iso).epochMilliseconds;
  } catch {
    return null;
  }
}

export function quotaWindowHasReset(
  window: QuotaWindow,
  nowMs: number,
): boolean {
  const resetsAtMs =
    window.resets_at === null ? null : parseInstantMs(window.resets_at);
  return resetsAtMs !== null && resetsAtMs <= nowMs;
}

function filterActiveWindows(snapshot: QuotaSnapshot): readonly QuotaWindow[] {
  const capturedAtMs = parseInstantMs(snapshot.captured_at);
  if (capturedAtMs === null) {
    return snapshot.windows;
  }
  return snapshot.windows.filter(
    (window) => !quotaWindowHasReset(window, capturedAtMs),
  );
}

export function primaryQuotaWindow(
  snapshot: QuotaSnapshot,
  windows: readonly QuotaWindow[] = filterActiveWindows(snapshot),
): QuotaWindow | null {
  const fiveHour = windows.find(
    (window) =>
      window.window_id === "5h" ||
      window.window_id.includes("5h") ||
      window.window_label.toLowerCase().includes("5-hour"),
  );
  if (fiveHour !== undefined) return fiveHour;
  const rolling = windows.find(
    (window) =>
      window.window_kind === "rolling" ||
      window.window_id === "2h" ||
      window.window_id === "daily",
  );
  return rolling ?? windows[0] ?? null;
}

export type RecommendedHarness = {
  readonly provider: QuotaSnapshot["provider"];
  readonly sourceCli: string;
  readonly accountKey: string;
  readonly priority: number;
  readonly usedPercent: number;
  readonly windowLabel: string;
  readonly resetsAt: string | null;
};

export function hasGlobalKillSwitch(
  killSwitches: readonly KillSwitch[],
): boolean {
  return killSwitches.some((entry) => entry.active && entry.scope === "global");
}

export function computeRecommendedHarness(
  quotas: readonly QuotaSnapshot[],
  priorities: readonly ProviderPriority[],
  killSwitches: readonly KillSwitch[],
  nowMs: number,
): RecommendedHarness | null {
  if (hasGlobalKillSwitch(killSwitches)) {
    return null;
  }

  const killedProviders = new Set(
    killSwitches
      .filter((entry) => entry.active && entry.scope === "provider")
      .map((entry) => entry.target.trim().toLowerCase()),
  );
  const rankMap = buildPriorityMap(priorities);

  const candidates: RecommendedHarness[] = [];
  for (const snapshot of sortQuotasByPriority(quotas, priorities)) {
    if (killedProviders.has(snapshot.provider.toLowerCase())) {
      continue;
    }
    const activeWindows = filterActiveWindows(snapshot);
    const primary = primaryQuotaWindow(snapshot, activeWindows);
    if (primary === null) {
      continue;
    }
    const usedPercent = primary.used_percent;
    if (usedPercent === null) {
      continue;
    }
    const anyUnavailable = activeWindows.some(
      (window) =>
        quotaWindowHasReset(window, nowMs) ||
        (window.used_percent !== null &&
          window.used_percent >= HIGH_UTILIZATION_THRESHOLD),
    );
    if (anyUnavailable) {
      continue;
    }
    candidates.push({
      provider: snapshot.provider,
      sourceCli: snapshot.source_cli,
      accountKey: snapshot.account_key,
      priority: rankMap.get(snapshot.provider) ?? 999,
      usedPercent,
      windowLabel: primary.window_label,
      resetsAt: primary.resets_at,
    });
  }

  if (candidates.length === 0) {
    return null;
  }

  const topFive = candidates.filter((candidate) => candidate.priority <= 5);
  const pool = topFive.length > 0 ? topFive : candidates;

  return (
    pool.toSorted((left, right) => {
      if (left.usedPercent !== right.usedPercent) {
        return left.usedPercent - right.usedPercent;
      }
      return left.priority - right.priority;
    })[0] ?? null
  );
}
