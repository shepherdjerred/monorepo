/** Range estimates are separate from verified current-cycle balances. */
import { useQuery } from "@tanstack/react-query";
import type { ComponentProps } from "react";

import { formatInt, providerTitle } from "#modules/llm/presentation.ts";
import { financeSummaryQuery } from "#modules/llm/reports/api.ts";
import type {
  FinancePosition,
  FinanceSummary,
} from "#modules/llm/reports/schema.ts";
import { formatRecordedUsd } from "#modules/llm/trace-cost.ts";
import { CashEquation } from "#modules/llm/workbench/cash-equation.tsx";
import {
  includesProvider,
  positionOf,
  type Providers,
} from "#modules/llm/workbench/finance.ts";
import { Kpi } from "#modules/llm/workbench/kpi.tsx";
import { ReportBlock } from "#modules/llm/workbench/report-block.tsx";
import { FILTER_KEYS, type Filters } from "#modules/llm/workbench/search.ts";

type Figure = ComponentProps<typeof Kpi>;

const NOTHING: FinancePosition = {
  gross_catalog_usd: 0,
  gateway_api_usd: 0,
  complimentary_savings_usd: 0,
  provider_billed_usd: null,
  reconciliation_delta_usd: null,
  included_credit_available_usd: 0,
  included_credit_applied_usd: 0,
  included_credit_remaining_usd: 0,
  net_cash_api_usd: 0,
  subscription_fee_usd: 0,
  subscription_api_equiv_usd: 0,
  subscription_roi_multiplier: null,
};

/** The total skips providers without a complete bill, so it is then a floor. */
export function billedFigure(
  summary: FinanceSummary,
  providers: Providers,
): Figure {
  const rows = summary.providers.filter(
    (row) =>
      includesProvider(providers, row.provider) &&
      (row.gateway_api_usd > 0 || row.provider_billed_usd !== null),
  );
  const missing = rows.filter((row) => row.provider_billed_usd === null);
  const billed = rows.reduce(
    (sum, row) => sum + (row.provider_billed_usd ?? 0),
    0,
  );
  const label = "Provider bills";
  if (rows.length === 0) {
    return { label, value: "None", hint: "no API use to bill" };
  }
  if (missing.length === rows.length) {
    return { label, value: "Unknown", hint: "no complete bill yet" };
  }
  return missing.length === 0
    ? {
        label,
        value: formatRecordedUsd(billed),
        hint: "every bill is complete",
      }
    : {
        label,
        value: `≥ ${formatRecordedUsd(billed)}`,
        hint: `no complete bill yet: ${missing.map((row) => providerTitle(row.provider)).join(", ")}`,
      };
}

function figures(summary: FinanceSummary, providers: Providers): Figure[] {
  const position = positionOf(summary, providers) ?? NOTHING;
  const roi = position.subscription_roi_multiplier;
  return [
    {
      label: "List price of API use",
      value: formatRecordedUsd(position.gross_catalog_usd),
      hint: "before free tokens and credits",
    },
    {
      label: "Free tokens",
      value: formatRecordedUsd(position.complimentary_savings_usd),
      hint: "recorded discounts only",
    },
    billedFigure(summary, providers),
    {
      label: "Included used",
      value: formatRecordedUsd(position.included_credit_applied_usd),
      hint: `${formatRecordedUsd(position.included_credit_remaining_usd)} estimated remaining`,
    },
    {
      label: "Purchased used",
      value:
        position.purchased_credit_applied_usd === undefined
          ? "Unknown"
          : formatRecordedUsd(position.purchased_credit_applied_usd),
      hint: "estimated reserve draw",
    },
    {
      label: "Est. uncovered",
      value: formatRecordedUsd(position.net_cash_api_usd),
      hint: "cash purchases unverified",
    },
    {
      label: "Plan fees",
      value: formatRecordedUsd(position.subscription_fee_usd),
      hint: "prorated for period",
    },
    {
      label: "Plan use at API prices",
      value: formatRecordedUsd(position.subscription_api_equiv_usd),
      hint:
        roi === null ? "no plan fee to compare" : `${roi.toFixed(2)}× the fees`,
    },
  ];
}

export function FinanceStrip({
  filters,
}: {
  readonly filters: Filters;
}): React.JSX.Element {
  const finance = useQuery(financeSummaryQuery(filters.range));
  const ignored = FILTER_KEYS.filter(
    (key) => key !== "provider" && filters[key] !== undefined,
  ).length;
  return (
    <div className="llm-slice">
      <ReportBlock query={finance} label="Period estimates">
        {(summary) => (
          <>
            <dl className="llm-kpis" aria-label="Spend and credits">
              {figures(summary, filters.provider).map((figure) => (
                <Kpi key={figure.label} {...figure} />
              ))}
            </dl>
            {ignored === 0 ? null : (
              <p className="llm-slice-note">
                {`Bills and credits exist only per provider, so these figures leave out ${formatInt(ignored)} active ${ignored === 1 ? "filter" : "filters"}. The charts and the rollup apply ${ignored === 1 ? "it" : "them"}.`}
              </p>
            )}
            <CashEquation summary={summary} providers={filters.provider} />
          </>
        )}
      </ReportBlock>
    </div>
  );
}
