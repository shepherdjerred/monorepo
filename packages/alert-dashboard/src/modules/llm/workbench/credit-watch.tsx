/** The rail's footer: how much of each provider's credit is gone. */
import { Meter } from "@shepherdjerred/console-ui";
import { useQuery } from "@tanstack/react-query";

import { formatUsd, providerTitle } from "#modules/llm/presentation.ts";
import { financeSummaryQuery } from "#modules/llm/reports/api.ts";
import type { ProviderPosition } from "#modules/llm/reports/schema.ts";

import { formatTokens } from "./format.ts";
import { ReportBlock } from "./report-block.tsx";
import type { Range } from "./search.ts";

function hasCredit(position: ProviderPosition): boolean {
  return position.included_credit_available_usd > 0;
}

/** Used-up credit is not a fault: later use is paid in cash. */
function creditSeverity(position: ProviderPosition): "ok" | "warning" {
  return position.included_credit_remaining_usd > 0 ? "ok" : "warning";
}

export function CreditMeter({
  position,
}: {
  readonly position: ProviderPosition;
}): React.JSX.Element {
  return hasCredit(position) ? (
    <Meter
      block
      label="Estimated credit used"
      value={position.included_credit_applied_usd}
      max={position.included_credit_available_usd}
      format={formatUsd}
      severity={creditSeverity(position)}
      detail={`${formatUsd(position.included_credit_remaining_usd)} estimated remaining`}
    />
  ) : (
    <span className="llm-muted">No estimated credit</span>
  );
}

/** Token counts are the provider's own, so they can trail today's use. */
function FreeTokens({
  position,
}: {
  readonly position: ProviderPosition;
}): React.JSX.Element | null {
  const today = position.complimentary_today;
  if (today === null || today.flagship_limit === 0) return null;
  return (
    <Meter
      block
      label="Free flagship tokens"
      value={today.flagship_tokens}
      max={today.flagship_limit}
      format={formatTokens}
      severity="ok"
      detail={`Today, last reported by ${providerTitle(position.provider)}`}
    />
  );
}

export function CreditWatch({
  range,
}: {
  readonly range: Range;
}): React.JSX.Element {
  const finance = useQuery(financeSummaryQuery(range));
  return (
    <div className="llm-credit-watch">
      <h2>Credit watch</h2>
      <ReportBlock query={finance} label="Credit">
        {({ providers }) => {
          const credited = providers.filter((position) => hasCredit(position));
          return (
            <>
              {credited.length === 0 ? (
                <span className="llm-facet-note">No estimated credit</span>
              ) : null}
              {credited.map((position) => (
                <Meter
                  key={position.provider}
                  block
                  label={providerTitle(position.provider)}
                  value={position.included_credit_applied_usd}
                  max={position.included_credit_available_usd}
                  format={formatUsd}
                  severity={creditSeverity(position)}
                />
              ))}
              {providers.map((position) => (
                <FreeTokens key={position.provider} position={position} />
              ))}
            </>
          );
        }}
      </ReportBlock>
    </div>
  );
}
