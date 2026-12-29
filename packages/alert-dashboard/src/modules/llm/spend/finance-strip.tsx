/** Six money figures of whole UTC days: from list price to cash paid. */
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
import { Kpi } from "#modules/llm/workbench/kpi.tsx";
import { ReportBlock } from "#modules/llm/workbench/report-block.tsx";
import type { Filters } from "#modules/llm/workbench/search.ts";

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
  provider: string | undefined,
): Figure {
  const rows = summary.providers.filter(
    (row) =>
      (provider === undefined || row.provider === provider) &&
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

function figures(
  summary: FinanceSummary,
  provider: string | undefined,
): Figure[] {
  const position =
    provider === undefined
      ? summary.total
      : (summary.providers.find((row) => row.provider === provider) ?? NOTHING);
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
      hint: "saved at list price",
    },
    billedFigure(summary, provider),
    {
      label: "Credits used",
      value: formatRecordedUsd(position.included_credit_applied_usd),
      hint: `${formatRecordedUsd(position.included_credit_remaining_usd)} left`,
    },
    {
      label: "API cash",
      value: formatRecordedUsd(position.net_cash_api_usd),
      hint: `plus ${formatRecordedUsd(position.subscription_fee_usd)} in plan fees`,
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
  const ignored = [
    filters.billingMode,
    filters.host,
    filters.caller,
    filters.model,
  ].filter((value) => value !== undefined).length;
  return (
    <div className="llm-slice">
      <ReportBlock query={finance} label="Cash position">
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
            <CashEquation summary={summary} provider={filters.provider} />
          </>
        )}
      </ReportBlock>
    </div>
  );
}
