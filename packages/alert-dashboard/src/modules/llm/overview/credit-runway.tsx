import { Chip, Meter, State } from "@shepherdjerred/console-ui";
import { useQuery } from "@tanstack/react-query";

import { formatUsd, providerTitle } from "#modules/llm/presentation.ts";
import { financeSummaryQuery } from "#modules/llm/reports/api.ts";
import type { ProviderPosition } from "#modules/llm/reports/schema.ts";
import { ProviderDot } from "#modules/llm/workbench/micro-bars.tsx";
import {
  creditSeverity,
  hasCredit,
} from "#modules/llm/workbench/credit-watch.tsx";
import { Panel } from "#modules/llm/workbench/panel.tsx";
import { ReportBlock } from "#modules/llm/workbench/report-block.tsx";
import type { Range } from "#modules/llm/workbench/search.ts";

function RunwayCard({
  position,
}: {
  readonly position: ProviderPosition;
}): React.JSX.Element {
  const { plan, subscription_roi_multiplier: roi } = position;
  return (
    <article className="llm-card">
      <header>
        <h3>
          <ProviderDot provider={position.provider} />
          {plan === null ? providerTitle(position.provider) : plan.plan_name}
        </h3>
        {roi === null ? null : (
          <Chip severity={roi >= 1 ? "ok" : "unknown"}>
            {`${roi.toFixed(2)}× fee`}
          </Chip>
        )}
      </header>
      {hasCredit(position) ? (
        <Meter
          block
          label="Credit used"
          value={position.included_credit_applied_usd}
          max={position.included_credit_available_usd}
          format={formatUsd}
          severity={creditSeverity(position)}
          detail={`${formatUsd(position.included_credit_remaining_usd)} left`}
        />
      ) : (
        <span className="llm-muted">No live credit</span>
      )}
      <span className="llm-card-foot">
        {position.subscription_fee_usd > 0
          ? `${formatUsd(position.subscription_api_equiv_usd)} of plan use for ${formatUsd(position.subscription_fee_usd)} in fees · `
          : ""}
        {`${formatUsd(position.net_cash_api_usd)} API cash`}
      </span>
    </article>
  );
}

export function CreditRunway({
  range,
}: {
  readonly range: Range;
}): React.JSX.Element {
  const finance = useQuery(financeSummaryQuery(range));
  const { data } = finance;
  return (
    <Panel
      title="Credit runway"
      note={
        data === undefined
          ? undefined
          : `whole UTC days, ${data.since} to ${data.until}`
      }
    >
      <ReportBlock query={finance} label="Credit runway">
        {({ providers }) =>
          providers.length === 0 ? (
            <State kind="empty">No plans or credits are recorded.</State>
          ) : (
            <div className="llm-cards">
              {providers.map((position) => (
                <RunwayCard key={position.provider} position={position} />
              ))}
            </div>
          )
        }
      </ReportBlock>
    </Panel>
  );
}
