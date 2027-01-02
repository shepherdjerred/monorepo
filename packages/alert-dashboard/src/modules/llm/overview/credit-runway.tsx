import { Temporal } from "@js-temporal/polyfill";
import { Chip, Meter, State } from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";

import { StaleNotice } from "#client/stale-notice.tsx";
import { runwayQuery, type Runway } from "#modules/llm/finance/api.ts";
import {
  formatUsd,
  formatInt,
  providerTitle,
} from "#modules/llm/presentation.ts";
import { ProviderDot } from "#modules/llm/workbench/micro-bars.tsx";
import { Panel } from "#modules/llm/workbench/panel.tsx";
import {
  isNotAvailable,
  NotAvailable,
} from "#modules/llm/workbench/report-block.tsx";
import { systemClock } from "#shared/time";

function money(value: number | null) {
  return value === null ? "Unknown" : formatUsd(value);
}

function stamp(value: string) {
  return Temporal.Instant.from(value)
    .toString({ smallestUnit: "minute" })
    .replace("T", " ")
    .replace("Z", " UTC");
}

function renewal(value: string | null) {
  if (value === null) return "Renewal unknown";
  const instant = Temporal.Instant.from(value);
  const days = Math.ceil(systemClock.now().until(instant).total("hour") / 24);
  return `${stamp(value)} · ${days > 0 ? `${String(days)}d left` : "expired"}`;
}

function RunwayCard({ row }: { readonly row: Runway }) {
  const unknown =
    row.needs_observation || row.stale || row.projected_purchased_usd === null;
  return (
    <article className="llm-card">
      <header>
        <h3>
          <ProviderDot provider={row.provider} /> {providerTitle(row.provider)}
        </h3>
        {row.at_risk ? (
          <Chip severity="warning">Shortfall likely</Chip>
        ) : unknown ? (
          <Chip severity="unknown">Check balance</Chip>
        ) : (
          <Chip severity="ok">On track</Chip>
        )}
      </header>
      <strong>{money(row.estimated_remaining_usd)} included left</strong>
      <span className="llm-card-foot">{renewal(row.expires_at)}</span>
      <dl className="llm-runway-data">
        <dt>Daily allowance</dt>
        <dd>{money(row.daily_allowance_usd)}</dd>
        <dt>7-day average</dt>
        <dd>{money(row.daily_spend_usd)}</dd>
        <dt>Projected depletion</dt>
        <dd>
          {row.depletion_at?.slice(0, 10) ??
            (unknown || row.at_risk ? "Unknown" : "None due")}
        </dd>
        <dt>Purchased reserve at check</dt>
        <dd>{money(row.purchased_usd)}</dd>
        <dt>Est. used since check</dt>
        <dd>{money(row.purchased_used_usd)}</dd>
        <dt>Projected reserve use</dt>
        <dd>{money(row.projected_purchased_usd)}</dd>
      </dl>
      <span className="llm-card-foot">
        {row.observed_at === null
          ? "No verified balance"
          : `Verified ${stamp(row.observed_at)} · ${money(row.included_usd)} of ${money(row.grant_usd)} included`}
      </span>
      {row.stale && <strong>Billing data stale</strong>}
      {row.needs_observation && <strong>Record a new balance in Spend.</strong>}
    </article>
  );
}

function Incentives({ usage }: { readonly usage: Runway["complimentary"] }) {
  return (
    <article className="llm-card">
      <h3>OpenAI data sharing</h3>
      {usage === null ? (
        <span>Daily usage unavailable</span>
      ) : (
        <>
          <strong>{money(usage.savings_usd)} estimated savings</strong>
          <span className="llm-card-foot">
            {stamp(usage.reported_at)} · resets at 00:00 UTC
          </span>
          {(
            [
              ["Flagship", usage.flagship_tokens, usage.flagship_limit],
              ["Mini", usage.mini_tokens, usage.mini_limit],
            ] as const
          ).map(
            ([label, used, limit]) =>
              limit > 0 && (
                <Meter
                  key={label}
                  block
                  label={label}
                  value={used}
                  max={limit}
                  format={formatInt}
                  severity="ok"
                  detail={
                    usage.unclassified_tokens > 0 || used > limit
                      ? "Remaining unknown"
                      : `${formatInt(limit - used)} tokens left`
                  }
                />
              ),
          )}
          {usage.unclassified_tokens > 0 && (
            <span className="llm-card-foot">
              {formatInt(usage.unclassified_tokens)} free tokens outside known
              groups
            </span>
          )}
        </>
      )}
    </article>
  );
}

function ForecastDetails({ rows }: { readonly rows: readonly Runway[] }) {
  return (
    <div className="llm-cards llm-runway">
      {rows.map((row) => (
        <RunwayCard key={row.provider} row={row} />
      ))}
      {rows
        .filter((row) => row.provider === "openai")
        .map((row) => (
          <Incentives key={row.provider} usage={row.complimentary} />
        ))}
    </div>
  );
}

export function CreditRunway({
  compact = false,
}: {
  readonly compact?: boolean;
}): React.JSX.Element {
  const query = useQuery(runwayQuery());
  const runway = Loaded.fromQueryOutcome(query, ["runway"]);
  return (
    <Panel
      title="Credit runway"
      note="Current billing cycles · estimates across all projects"
    >
      <LoadingBlock
        values={{ runway }}
        fallback={<State kind="loading">Loading credit forecasts…</State>}
        renderError={(errors) =>
          isNotAvailable(errors[0].error) ? (
            <NotAvailable label="Credit runway" />
          ) : (
            <State kind="error">
              Forecast unavailable · {Loaded.messageOf(errors[0].error)}
            </State>
          )
        }
      >
        {({ runway: rows }, meta) => (
          <>
            <StaleNotice errors={meta.errors} label="Credit runway" />
            {rows.length === 0 && (
              <State kind="empty">No subscription forecasts available.</State>
            )}
            {compact && rows.length > 0 ? (
              <details className="llm-runway-summary">
                <summary>
                  Forecast and free tokens
                  {rows.map((row) => (
                    <span key={row.provider}>
                      <ProviderDot provider={row.provider} />{" "}
                      {providerTitle(row.provider)}{" "}
                      {money(row.estimated_remaining_usd)}
                      {row.at_risk
                        ? " · Shortfall likely"
                        : row.stale || row.needs_observation
                          ? " · Check balance"
                          : ""}
                    </span>
                  ))}
                </summary>
                <ForecastDetails rows={rows} />
              </details>
            ) : (
              <ForecastDetails rows={rows} />
            )}
          </>
        )}
      </LoadingBlock>
    </Panel>
  );
}
