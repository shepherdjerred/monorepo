/** The headline figures of the current slice, then how gross became cash. */
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { formatInt } from "#modules/llm/presentation.ts";
import {
  financeSummaryQuery,
  groupedSpendQuery,
  totalSpendQuery,
} from "#modules/llm/reports/api.ts";
import type { GroupedSpendRow } from "#modules/llm/reports/schema.ts";
import type { BillingMode } from "#modules/llm/schema.ts";

import { CashEquation } from "./cash-equation.tsx";
import {
  formatGroupCost,
  formatMs,
  formatRatio,
  formatTokens,
} from "./format.ts";
import { Kpi } from "./kpi.tsx";
import { ReportBlock } from "./report-block.tsx";
import { RANGE_TITLES, type Filters } from "./search.ts";

type ModeTotals = Readonly<Partial<Record<BillingMode, GroupedSpendRow>>>;

function byMode(rows: readonly GroupedSpendRow[]): ModeTotals {
  return Object.fromEntries(rows.map((row) => [row.billing_mode, row]));
}

/** API and plan figures side by side: they are never averaged or added. */
function PerMode({
  totals,
  read,
}: {
  readonly totals: ModeTotals;
  readonly read: (row: GroupedSpendRow) => ReactNode;
}): React.JSX.Element {
  const { api, subscription } = totals;
  if (api === undefined && subscription === undefined) return <>—</>;
  return (
    <>
      {api === undefined ? null : (
        <span>
          {read(api)}
          <small>API</small>
        </span>
      )}
      {subscription === undefined ? null : (
        <span>
          {read(subscription)}
          <small>plan</small>
        </span>
      )}
    </>
  );
}

type Latency = {
  readonly duration: ReactNode;
  readonly firstToken: ReactNode;
};

/** Percentiles of groups cannot be combined, so the total has its own report. */
function useLatency(
  filters: Filters,
  rows: readonly GroupedSpendRow[],
): Latency {
  const total = useQuery(totalSpendQuery(filters));
  const row = total.data?.[0];
  if (row !== undefined) {
    return {
      duration: formatMs(row.duration_ms_p95),
      firstToken: formatMs(row.ttft_ms_p95),
    };
  }
  return total.isError
    ? {
        duration: (
          <PerMode
            totals={byMode(rows)}
            read={(entry) => formatMs(entry.duration_ms_p95)}
          />
        ),
        firstToken:
          rows.map((entry) => formatMs(entry.ttft_ms_p95)).join(" / ") || "—",
      }
    : { duration: "…", firstToken: "…" };
}

function KpiRow({
  rows,
  filters,
}: {
  readonly rows: readonly GroupedSpendRow[];
  readonly filters: Filters;
}): React.JSX.Element {
  const totals = byMode(rows);
  const latency = useLatency(filters, rows);
  const sum = (read: (row: GroupedSpendRow) => number) =>
    rows.reduce((total, row) => total + read(row), 0);
  const requests = sum((row) => row.request_count);
  const errors = sum((row) => row.error_count);
  const unpriced = sum((row) => row.unpriced_request_count);
  return (
    <dl className="llm-kpis" aria-label="Totals for this slice">
      <Kpi
        label="Requests"
        value={formatInt(requests)}
        hint={`${RANGE_TITLES[filters.range]} · ${formatTokens(sum((row) => row.output_tokens))} tokens out`}
      />
      <Kpi
        label="API cost / Plan equivalent"
        value={
          <PerMode
            totals={totals}
            read={(row) =>
              formatGroupCost(
                row.billing_mode === "api"
                  ? row.api_cost_usd
                  : row.subscription_equivalent_usd,
                row,
              )
            }
          />
        }
        hint={
          requests === 0
            ? "no requests"
            : unpriced === 0
              ? "every request priced"
              : `${formatInt(unpriced)} unpriced, not in the sum`
        }
      />
      <Kpi
        label="Cache hit rate"
        value={
          <PerMode
            totals={totals}
            read={(row) => formatRatio(row.cache_hit_rate)}
          />
        }
        hint={`${formatTokens(
          sum((row) => row.cached_input_tokens + row.cache_read_tokens),
        )} tokens from cache`}
      />
      <Kpi
        label="p95 duration"
        value={latency.duration}
        hint={<>first token {latency.firstToken}</>}
      />
      <Kpi
        label="Error rate"
        value={formatRatio(requests === 0 ? null : errors / requests)}
        hint={`${formatInt(errors)} of ${formatInt(requests)} failed`}
      />
    </dl>
  );
}

export function SliceStrip({
  filters,
}: {
  readonly filters: Filters;
}): React.JSX.Element {
  const totals = useQuery(groupedSpendQuery(filters, "billing_mode"));
  const finance = useQuery(financeSummaryQuery(filters.range));
  return (
    <div className="llm-slice">
      <ReportBlock query={totals} label="Totals">
        {(rows) => <KpiRow rows={rows} filters={filters} />}
      </ReportBlock>
      <ReportBlock query={finance} label="Cash position">
        {(summary) => (
          <CashEquation summary={summary} providers={filters.provider} />
        )}
      </ReportBlock>
    </div>
  );
}
