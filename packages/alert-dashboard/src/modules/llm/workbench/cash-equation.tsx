import { providerTitle } from "#modules/llm/presentation.ts";
import type {
  FinancePosition,
  FinanceSummary,
} from "#modules/llm/reports/schema.ts";
import { formatRecordedUsd } from "#modules/llm/trace-cost.ts";

function positionFor(
  summary: FinanceSummary,
  provider: string | undefined,
): FinancePosition | undefined {
  return provider === undefined
    ? summary.total
    : summary.providers.find((row) => row.provider === provider);
}

/** Bills can differ from what the gateway recorded; that gap is its own term. */
export function CashEquation({
  summary,
  provider,
}: {
  readonly summary: FinanceSummary;
  readonly provider: string | undefined;
}): React.JSX.Element {
  const position = positionFor(summary, provider);
  const scope =
    provider === undefined ? "All API use" : providerTitle(provider);
  const days =
    summary.since === summary.until
      ? summary.since
      : `${summary.since} to ${summary.until}`;
  if (position === undefined) {
    return (
      <p className="llm-equation">{`No API ledger for ${scope}, ${days} (UTC days).`}</p>
    );
  }
  const {
    gross_catalog_usd: gross,
    complimentary_savings_usd: free,
    included_credit_applied_usd: credits,
    net_cash_api_usd: cash,
  } = position;
  const outside = cash - (gross - free - credits);
  return (
    <div className="llm-equation">
      <p className="llm-equation-terms">
        <span>{`${formatRecordedUsd(gross)} list price`}</span>
        <span>{`− ${formatRecordedUsd(free)} free tokens`}</span>
        {Math.abs(outside) < 0.005 ? null : (
          <span>
            {`${outside > 0 ? "+" : "−"} ${formatRecordedUsd(Math.abs(outside))} billing difference`}
          </span>
        )}
        <span>{`− ${formatRecordedUsd(credits)} credits`}</span>
        <strong>{`= ${formatRecordedUsd(cash)} cash`}</strong>
      </p>
      <span className="llm-equation-scope">
        {`${scope}, whole UTC days ${days}`}
        {position.provider_billed_usd === null ? " · no complete bill yet" : ""}
      </span>
    </div>
  );
}
