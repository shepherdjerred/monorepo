/** Each provider's plan, credit and free tokens; a card opens its ledger. */
import { Chip, Meter, State } from "@shepherdjerred/console-ui";
import { useQuery } from "@tanstack/react-query";

import { OpenAiComplimentaryUsage } from "#modules/llm/finance/credit-section.tsx";
import { formatUsd, providerTitle } from "#modules/llm/presentation.ts";
import { financeSummaryQuery } from "#modules/llm/reports/api.ts";
import type { ProviderPosition } from "#modules/llm/reports/schema.ts";
import { CreditMeter } from "#modules/llm/workbench/credit-watch.tsx";
import { formatTokens } from "#modules/llm/workbench/format.ts";
import { ProviderDot } from "#modules/llm/workbench/micro-bars.tsx";
import { Panel } from "#modules/llm/workbench/panel.tsx";
import { ReportBlock } from "#modules/llm/workbench/report-block.tsx";
import {
  creditSelection,
  useWorkbench,
  type Range,
} from "#modules/llm/workbench/search.ts";

function FreeTokenMeters({
  position,
}: {
  readonly position: ProviderPosition;
}): React.JSX.Element | null {
  const today = position.complimentary_today;
  if (today === null) return null;
  const meters = [
    {
      label: "Free tokens, flagship",
      used: today.flagship_tokens,
      limit: today.flagship_limit,
    },
    {
      label: "Free tokens, mini",
      used: today.mini_tokens,
      limit: today.mini_limit,
    },
  ].filter((meter) => meter.limit > 0);
  return (
    <>
      {meters.map((meter) => (
        <Meter
          key={meter.label}
          block
          label={meter.label}
          value={meter.used}
          max={meter.limit}
          format={formatTokens}
          severity="ok"
        />
      ))}
      <span className="llm-card-foot">
        {`Today (UTC), last reported by ${providerTitle(position.provider)}`}
      </span>
    </>
  );
}

function PlanCard({
  position,
  selected,
  onOpen,
}: {
  readonly position: ProviderPosition;
  readonly selected: boolean;
  readonly onOpen: () => void;
}): React.JSX.Element {
  const { plan, subscription_roi_multiplier: roi } = position;
  const name = providerTitle(position.provider);
  return (
    <article className="llm-card" data-selected={selected ? "" : undefined}>
      <header>
        <h3>
          <ProviderDot provider={position.provider} />
          <button
            type="button"
            className="llm-row-btn"
            aria-expanded={selected}
            onClick={onOpen}
          >
            {name}
          </button>
        </h3>
        {roi === null ? null : (
          <Chip severity={roi >= 1 ? "ok" : "unknown"}>
            {`${roi.toFixed(2)}× fee`}
          </Chip>
        )}
      </header>
      <span className="llm-card-foot">
        {plan === null
          ? "No plan recorded"
          : `${plan.plan_name} · ${formatUsd(plan.monthly_fee_usd)} a month`}
      </span>
      <CreditMeter position={position} />
      <FreeTokenMeters position={position} />
    </article>
  );
}

export function PlansAndCredits({
  range,
}: {
  readonly range: Range;
}): React.JSX.Element {
  const { search, update } = useWorkbench();
  const finance = useQuery(financeSummaryQuery(range));
  return (
    <Panel title="Plans and credits" note="open a provider for its ledger">
      <OpenAiComplimentaryUsage />
      <ReportBlock query={finance} label="Plans and credits">
        {({ providers }) =>
          providers.length === 0 ? (
            <State kind="empty">No plans or credits are recorded.</State>
          ) : (
            <div className="llm-cards">
              {providers.map((position) => {
                const selection = creditSelection(position.provider);
                const selected = search.selected === selection;
                return (
                  <PlanCard
                    key={position.provider}
                    position={position}
                    selected={selected}
                    onOpen={() => {
                      update({ selected: selected ? undefined : selection });
                    }}
                  />
                );
              })}
            </div>
          )
        }
      </ReportBlock>
    </Panel>
  );
}
