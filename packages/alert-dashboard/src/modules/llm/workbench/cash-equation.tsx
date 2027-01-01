import type { FinanceSummary } from "#modules/llm/reports/schema.ts";
import { formatRecordedUsd } from "#modules/llm/trace-cost.ts";

import { positionOf, providerScope, type Providers } from "./finance.ts";

/** Bills can differ from what the gateway recorded; that gap is its own term. */
export function CashEquation({
  summary,
  providers,
}: {
  readonly summary: FinanceSummary;
  readonly providers: Providers;
}): React.JSX.Element {
  const position = positionOf(summary, providers);
  const scope = providerScope(providers);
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
  const purchased = position.purchased_credit_applied_usd;
  const outside = cash - (gross - free - credits - (purchased ?? 0));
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
        <span>{`− ${formatRecordedUsd(credits)} included`}</span>
        {purchased !== undefined && (
          <span>{`− ${formatRecordedUsd(purchased)} purchased`}</span>
        )}
        <strong>{`= ${formatRecordedUsd(cash)} est. uncovered`}</strong>
      </p>
      <span className="llm-equation-scope">
        {`${scope}, whole UTC days ${days}`}
        {position.provider_billed_usd === null ? " · no complete bill yet" : ""}
      </span>
    </div>
  );
}
