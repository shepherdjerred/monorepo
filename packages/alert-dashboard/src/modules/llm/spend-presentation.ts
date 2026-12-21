import { Temporal } from "@js-temporal/polyfill";

import { formatInt } from "./presentation.ts";
import type {
  BillingMode,
  DailySpendRow,
  SpendSummaryRow,
  TraceArchiveRow,
} from "./schema.ts";
import {
  formatRecordedUsd,
  hasUnpricedLegacyUsage,
  recordedTraceCostUsd,
} from "./trace-cost.ts";

type SpendTotal = {
  costUsd: number;
  requestCount: number;
  unpricedRequestCount: number;
};

function emptySpend(): SpendTotal {
  return { costUsd: 0, requestCount: 0, unpricedRequestCount: 0 };
}

function traceSpend(trace: TraceArchiveRow): SpendTotal {
  const cost = recordedTraceCostUsd(trace);
  return {
    costUsd: cost ?? 0,
    requestCount: 1,
    unpricedRequestCount: cost === null ? 1 : 0,
  };
}

function rollupSpend({
  costUsd,
  inputTokens,
  outputTokens,
  requestCount,
  unpricedRequestCount,
}: {
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  requestCount: number;
  unpricedRequestCount: number | undefined;
}): SpendTotal {
  return {
    costUsd,
    requestCount,
    unpricedRequestCount:
      unpricedRequestCount ??
      (hasUnpricedLegacyUsage(costUsd, inputTokens, outputTokens)
        ? requestCount
        : 0),
  };
}

export function spendRowTotal(row: SpendSummaryRow): SpendTotal {
  return rollupSpend({
    costUsd: row.total_cost_usd,
    inputTokens: row.total_input_tokens,
    outputTokens: row.total_output_tokens,
    requestCount: row.request_count,
    unpricedRequestCount: row.unpriced_request_count,
  });
}

function addSpend(total: SpendTotal, next: SpendTotal): void {
  total.costUsd += next.costUsd;
  total.requestCount += next.requestCount;
  total.unpricedRequestCount += next.unpricedRequestCount;
}

function availableCost(total: SpendTotal): number | null {
  return total.unpricedRequestCount > 0 &&
    total.unpricedRequestCount >= total.requestCount
    ? null
    : total.costUsd;
}

export function formatSpendTotal(total: SpendTotal): string {
  const cost = availableCost(total);
  if (cost === null) return "Unavailable";
  return formatRecordedUsd(cost);
}

export function formatUnpricedRequests(count: number): string {
  return `${formatInt(count)} ${count === 1 ? "request" : "requests"} unpriced`;
}

export function spendHint(total: SpendTotal, label: string): string {
  return total.unpricedRequestCount === 0
    ? label
    : `${label} · ${formatUnpricedRequests(total.unpricedRequestCount)}`;
}

export function summarizeSpendMetrics(
  spendRows: readonly SpendSummaryRow[],
  traces: readonly TraceArchiveRow[],
) {
  const totals = { api: emptySpend(), subscription: emptySpend() };
  const workloads = new Set(traces.map((trace) => trace.caller));
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  if (spendRows.length > 0) {
    for (const row of spendRows) {
      addSpend(totals[row.billing_mode], spendRowTotal(row));
      workloads.add(row.caller);
      totalInputTokens += row.total_input_tokens;
      totalOutputTokens += row.total_output_tokens;
    }
  } else {
    for (const trace of traces) {
      addSpend(totals[trace.billing_mode], traceSpend(trace));
      totalInputTokens += trace.input_tokens;
      totalOutputTokens += trace.output_tokens;
    }
  }
  return {
    api: totals.api,
    subscription: totals.subscription,
    totalRequests: totals.api.requestCount + totals.subscription.requestCount,
    activeWorkloads: workloads.size,
    totalInputTokens,
    totalOutputTokens,
  };
}

const DAILY_SERIES = [
  { mode: "api", name: "API Cash Spend" },
  { mode: "subscription", name: "Subscription API Equivalent" },
] as const;

export function buildDailySpendSeries(rows: readonly DailySpendRow[]) {
  const buckets = new Map<number, Record<BillingMode, SpendTotal>>();
  for (const row of rows) {
    const day =
      Temporal.PlainDate.from(row.day).toZonedDateTime("UTC")
        .epochMilliseconds / 1000;
    const totals = buckets.get(day) ?? {
      api: emptySpend(),
      subscription: emptySpend(),
    };
    addSpend(
      totals[row.billing_mode],
      rollupSpend({
        costUsd: row.cost_usd,
        inputTokens: row.input_tokens,
        outputTokens: row.output_tokens,
        requestCount: row.request_count,
        unpricedRequestCount: row.unpriced_request_count,
      }),
    );
    buckets.set(day, totals);
  }

  const days = [...buckets.entries()].toSorted(
    ([left], [right]) => left - right,
  );
  return DAILY_SERIES.map(({ mode, name }) => ({
    name,
    points: days.flatMap(([day, totals]) => {
      const amount = availableCost(totals[mode]);
      return amount === null || totals[mode].requestCount === 0
        ? []
        : [[day, amount] as const];
    }),
    unpricedRequestCount: days.reduce(
      (count, [, totals]) => count + totals[mode].unpricedRequestCount,
      0,
    ),
  }));
}
