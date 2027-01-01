import { useState } from "react";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import { renderQueryGate } from "@shepherdjerred/storm-stats/client/components/brand.tsx";
import { SpaLink } from "@shepherdjerred/storm-stats/client/components/spa-link.tsx";
import {
  formatCalendarDayLabel,
  formatInt,
  formatPercent,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { navigate } from "@shepherdjerred/storm-stats/client/router.ts";
import {
  ExploreQuerySchema,
  OverviewActivitySchema,
  type OverviewActivity as Activity,
} from "@shepherdjerred/storm-stats/shared/explore.ts";
import {
  CompareDays,
  MetricCards,
} from "@shepherdjerred/storm-stats/client/views/explore/activity-visuals.tsx";
import { metrics } from "@shepherdjerred/storm-stats/client/views/explore/explore-tools.tsx";
import "@shepherdjerred/storm-stats/client/styles/explore.css";
import "./overview.css";

const OVERVIEW_METRICS = [
  "players",
  "newPlayers",
  "sessions",
  "activeHours",
  "connectedHours",
] as const;
const PERIODS = [
  ["7full", "Last 7 full days"],
  ["today", "Today"],
  ["yesterday", "Yesterday"],
  ["7d", "Last 7 days"],
  ["30d", "Last 30 days"],
  ["90d", "Last 90 days"],
] as const;

function readPeriod(search: string) {
  const input = new URLSearchParams(search);
  const result = ExploreQuerySchema.safeParse(Object.fromEntries(input));
  const query =
    result.success && result.data.section === "activity"
      ? result.data
      : ExploreQuerySchema.parse({});
  const range = new URLSearchParams();
  if (query.from !== undefined && query.to !== undefined) {
    range.set("from", query.from);
    range.set("to", query.to);
  } else {
    range.set("range", query.range ?? "7full");
  }
  return { query, range, valid: result.success };
}

function setOverview(params: URLSearchParams) {
  navigate("/?" + params.toString(), { preserveScroll: true });
}

export function OverviewDates({ search }: { readonly search: string }) {
  const { query } = readPeriod(search);
  const preset = query.from === undefined ? (query.range ?? "7full") : "custom";
  return <PeriodForm key={preset} preset={preset} search={search} />;
}

function PeriodForm({
  preset,
  search,
}: {
  readonly preset: string;
  readonly search: string;
}) {
  const [custom, setCustom] = useState(preset === "custom");
  const [error, setError] = useState("");
  const { query } = readPeriod(search);
  return (
    <form
      className="overview-dates"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const checked = ExploreQuerySchema.safeParse({
          from: form.get("from"),
          to: form.get("to"),
        });
        const from = checked.success ? checked.data.from : undefined;
        const to = checked.success ? checked.data.to : undefined;
        if (from === undefined || to === undefined) {
          setError("Choose up to 90 days in chronological order.");
          return;
        }
        setError("");
        setOverview(new URLSearchParams({ from, to, metric: query.metric }));
      }}
    >
      <label>
        Historical activity{" "}
        <select
          value={custom ? "custom" : preset}
          onChange={(event) => {
            const value = event.currentTarget.value;
            setCustom(value === "custom");
            if (value !== "custom")
              setOverview(
                new URLSearchParams({ range: value, metric: query.metric }),
              );
          }}
        >
          {PERIODS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
          <option value="custom">Custom dates</option>
        </select>
      </label>
      {custom && (
        <>
          <label>
            From{" "}
            <input
              type="date"
              name="from"
              required
              key={query.from}
              defaultValue={query.from}
            />
          </label>
          <label>
            Through{" "}
            <input
              type="date"
              name="to"
              required
              key={query.to}
              defaultValue={query.to}
            />
          </label>
          <button type="submit" className="btn">
            Apply
          </button>
        </>
      )}
      {error.length > 0 && <span role="alert">{error}</span>}
    </form>
  );
}

function CohortPreview({ data }: { readonly data: Activity }) {
  const params = new URLSearchParams({
    section: "retention",
    from: data.cohortFrom,
    to: data.current.to,
  });
  return (
    <section className="panel overview-cohorts">
      <div className="panel-header">
        <h2>Weekly retention</h2>
      </div>
      <p className="panel-subtitle">Returned in the week after joining</p>
      {data.cohorts.length === 0 ? (
        <p>No recorded cohorts for these four join weeks.</p>
      ) : (
        <ul>
          {data.cohorts.map((group) => {
            const rate = group.rates.w1;
            const link = new URLSearchParams(params);
            link.set("cohort", group.week);
            link.set("horizon", "w1");
            return (
              <li key={group.week}>
                <SpaLink href={"/explore?" + link.toString()}>
                  <span>
                    {formatCalendarDayLabel(group.week)} ·{" "}
                    {formatInt(group.size)} new
                  </span>
                  <strong>
                    {rate.percent === null
                      ? rate.pending > 0
                        ? "Pending"
                        : "No data"
                      : formatPercent(rate.percent, 1)}
                  </strong>
                </SpaLink>
                {rate.live > 0 && (
                  <small>
                    {rate.returned} of {rate.eligible} · Partial
                  </small>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <SpaLink href={"/explore?" + params.toString()}>
        Explore retention
      </SpaLink>
    </section>
  );
}

function ActivityCharts({
  data,
  search,
}: {
  readonly data: Activity;
  readonly search: string;
}) {
  const { query } = readPeriod(search);
  const { metric, day } = query;
  function update(nextMetric: typeof metric, nextDay?: string) {
    const params = new URLSearchParams({
      from: data.current.from,
      to: data.current.to,
      metric: nextMetric,
    });
    if (nextDay !== undefined) params.set("day", nextDay);
    if (nextDay === undefined && query.from === undefined) {
      params.delete("from");
      params.delete("to");
      params.set("range", query.range ?? "7full");
    }
    setOverview(params);
  }
  const drill = new URLSearchParams({
    from: data.current.from,
    to: data.current.to,
    metric,
  });
  const selected =
    day !== undefined && data.days.some((pair) => pair.current.from === day)
      ? day
      : undefined;
  if (selected !== undefined) drill.set("day", selected);
  return (
    <div className="stack-lg explore overview-activity">
      <MetricCards
        data={data}
        metric={metric}
        options={OVERVIEW_METRICS}
        onMetric={(next) => {
          update(next, selected);
        }}
      />
      <div className="overview-split">
        <section className="panel">
          <div className="panel-header">
            <h2>{metrics[metric]} by day</h2>
            <span className="panel-subtitle">Pacific time</span>
          </div>
          <CompareDays
            data={data}
            metric={metric}
            selectedDay={selected}
            onDay={(next) => {
              update(metric, next);
            }}
          />
          <SpaLink href={"/explore?" + drill.toString()}>
            {selected === undefined
              ? "Explore this period"
              : "See players for " + formatCalendarDayLabel(selected)}
          </SpaLink>
        </section>
        <CohortPreview data={data} />
      </div>
    </div>
  );
}

export function OverviewActivity({ search }: { readonly search: string }) {
  const { range, valid } = readPeriod(search);
  const summary = useApiQuery(
    "/api/v1/explore/summary?" + range.toString(),
    OverviewActivitySchema,
  );
  if (!valid)
    return (
      <p>
        Invalid activity selection. <SpaLink href="/">Reset overview</SpaLink>
      </p>
    );
  return renderQueryGate(summary, "Loading activity comparison…", (data) => (
    <ActivityCharts data={data} search={search} />
  ));
}
