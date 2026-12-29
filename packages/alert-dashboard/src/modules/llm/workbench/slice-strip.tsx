/** The headline figures of the current slice, then how gross became cash. */
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { formatInt } from "#modules/llm/presentation.ts";
import {
  financeSummaryQuery,
  groupedSpendQuery,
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

function KpiRow({
  rows,
  filters,
}: {
  readonly rows: readonly GroupedSpendRow[];
  readonly filters: Filters;
}): React.JSX.Element {
  const totals = byMode(rows);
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
          unpriced === 0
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
        value={
          <PerMode
            totals={totals}
            read={(row) => formatMs(row.duration_ms_p95)}
          />
        }
        hint={
          <>
            first token{" "}
            {rows.map((row) => formatMs(row.ttft_ms_p95)).join(" / ") || "—"}
          </>
        }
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
  note,
}: {
  readonly filters: Filters;
  /** Said under the figures, e.g. which active filter they leave out. */
  readonly note?: string | undefined;
}): React.JSX.Element {
  const totals = useQuery(groupedSpendQuery(filters, "billing_mode"));
  const finance = useQuery(financeSummaryQuery(filters.range));
  return (
    <div className="llm-slice">
      <ReportBlock query={totals} label="Totals">
        {(rows) => <KpiRow rows={rows} filters={filters} />}
      </ReportBlock>
      {note === undefined ? null : <p className="llm-slice-note">{note}</p>}
      <ReportBlock query={finance} label="Cash position">
        {(summary) => (
          <CashEquation summary={summary} provider={filters.provider} />
        )}
      </ReportBlock>
    </div>
  );
}
