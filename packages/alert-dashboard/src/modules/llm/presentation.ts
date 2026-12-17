import { Temporal } from "@js-temporal/polyfill";

import {
  ProviderSchema,
  type BillingMode,
  type KillSwitch,
  type ProviderPriority,
  type QuotaSnapshot,
  type QuotaWindow,
  type SpendSummaryRow,
  type TraceArchiveRow,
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

/** Approximate USD-per-1M-token rates used to estimate notional value for flat subscription calls. */
const NOTIONAL_RATES_PER_MILLION: ReadonlyMap<
  string,
  { readonly input: number; readonly output: number }
> = new Map([
  ["anthropic", { input: 3, output: 15 }],
  ["openai", { input: 2.5, output: 10 }],
  ["google", { input: 1.25, output: 5 }],
  ["xai", { input: 3, output: 15 }],
  ["groq", { input: 0.59, output: 0.79 }],
  ["meta", { input: 0.4, output: 0.8 }],
  ["moonshot", { input: 0.6, output: 2.5 }],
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

function filterActiveWindows(snapshot: QuotaSnapshot): readonly QuotaWindow[] {
  const capturedAtMs = parseInstantMs(snapshot.captured_at);
  if (capturedAtMs === null) {
    return snapshot.windows;
  }
  return snapshot.windows.filter((window) => {
    if (window.resets_at === null) return true;
    const resetsAtMs = parseInstantMs(window.resets_at);
    return resetsAtMs === null || resetsAtMs > capturedAtMs;
  });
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
    const anyHighOrExhausted = activeWindows.some(
      (window) =>
        window.used_percent !== null &&
        window.used_percent >= HIGH_UTILIZATION_THRESHOLD,
    );
    if (anyHighOrExhausted) {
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

export function estimateTokenEquivUsd(
  provider: string,
  inputTokens: number,
  outputTokens: number,
): number {
  const rates = NOTIONAL_RATES_PER_MILLION.get(provider.toLowerCase()) ?? {
    input: 2,
    output: 8,
  };
  const inputUsd = (Math.max(0, inputTokens) / 1_000_000) * rates.input;
  const outputUsd = (Math.max(0, outputTokens) / 1_000_000) * rates.output;
  return inputUsd + outputUsd;
}

export type SpendMetricsSummary = {
  readonly apiCashUsd: number;
  readonly subEquivUsd: number;
  readonly totalRequests: number;
  readonly activeWorkloads: number;
  readonly totalInputTokens: number;
  readonly totalOutputTokens: number;
};

function resolveSubEquivUsd(
  costUsd: number,
  provider: string,
  inputTokens: number,
  outputTokens: number,
): number {
  return costUsd > 0
    ? costUsd
    : estimateTokenEquivUsd(provider, inputTokens, outputTokens);
}

function summarizeFromRows(
  rows: readonly {
    readonly caller: string;
    readonly provider: string;
    readonly billing_mode: string;
    readonly cost_usd: number;
    readonly input_tokens: number;
    readonly output_tokens: number;
    readonly request_count: number;
  }[],
  extraCallers: readonly string[],
): SpendMetricsSummary {
  let apiCashUsd = 0;
  let subEquivUsd = 0;
  let totalRequests = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  const workloads = new Set<string>(extraCallers);

  for (const row of rows) {
    workloads.add(row.caller);
    totalRequests += row.request_count;
    totalInputTokens += row.input_tokens;
    totalOutputTokens += row.output_tokens;
    if (row.billing_mode === "api") {
      apiCashUsd += row.cost_usd;
    } else {
      subEquivUsd += resolveSubEquivUsd(
        row.cost_usd,
        row.provider,
        row.input_tokens,
        row.output_tokens,
      );
    }
  }

  return {
    apiCashUsd,
    subEquivUsd,
    totalRequests,
    activeWorkloads: workloads.size,
    totalInputTokens,
    totalOutputTokens,
  };
}

export function summarizeSpendMetrics(
  spendRows: readonly SpendSummaryRow[],
  traces: readonly TraceArchiveRow[],
): SpendMetricsSummary {
  const traceCallers = traces.map((trace) => trace.caller);
  if (spendRows.length > 0) {
    return summarizeFromRows(
      spendRows.map((row) => ({
        caller: row.caller,
        provider: row.provider,
        billing_mode: row.billing_mode,
        cost_usd: row.total_cost_usd,
        input_tokens: row.total_input_tokens,
        output_tokens: row.total_output_tokens,
        request_count: row.request_count,
      })),
      traceCallers,
    );
  }
  return summarizeFromRows(
    traces.map((trace) => ({
      caller: trace.caller,
      provider: trace.provider,
      billing_mode: trace.billing_mode,
      cost_usd: trace.cost_usd,
      input_tokens: trace.input_tokens,
      output_tokens: trace.output_tokens,
      request_count: 1,
    })),
    [],
  );
}

export type DailySpendSeries = {
  readonly name: string;
  readonly points: readonly [number, number][];
};

export function buildDailySpendSeries(
  traces: readonly TraceArchiveRow[],
): readonly DailySpendSeries[] {
  const buckets = new Map<number, { apiCash: number; subEquiv: number }>();

  for (const trace of traces) {
    let dayEpochSec: number;
    try {
      const date = Temporal.Instant.from(trace.started_at)
        .toZonedDateTimeISO("UTC")
        .toPlainDate();
      dayEpochSec = Math.floor(
        date.toZonedDateTime({ timeZone: "UTC" }).epochMilliseconds / 1000,
      );
    } catch {
      continue;
    }
    const current = buckets.get(dayEpochSec) ?? { apiCash: 0, subEquiv: 0 };
    if (trace.billing_mode === "api") {
      current.apiCash += trace.cost_usd;
    } else {
      current.subEquiv += resolveSubEquivUsd(
        trace.cost_usd,
        trace.provider,
        trace.input_tokens,
        trace.output_tokens,
      );
    }
    buckets.set(dayEpochSec, current);
  }

  const days = [...buckets.keys()].toSorted((a, b) => a - b);
  return [
    {
      name: "API Cash Spend",
      points: days.map((day) => [day, buckets.get(day)?.apiCash ?? 0]),
    },
    {
      name: "Subscription Equiv Value",
      points: days.map((day) => [day, buckets.get(day)?.subEquiv ?? 0]),
    },
  ];
}
