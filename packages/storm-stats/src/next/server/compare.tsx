/** One number over the chosen dates, beside the dates before. */
import { useState } from "react";
import { Panel, Select } from "@shepherdjerred/storm-theme/react";
import {
  EXPLORE_METRICS,
  type ExploreResponse,
} from "@shepherdjerred/storm-stats/shared/explore.ts";
import type { ServerExploreResponse } from "@shepherdjerred/storm-stats/shared/next/server-explore.ts";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import {
  formatCalendarDayLabel,
  formatCount,
  formatInt,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { useServerAddress, useServerReport } from "./address.ts";
import { downloadCsv } from "./csv.ts";
import { CLEARED, Filters } from "./filters.tsx";
import { METRIC_LABELS } from "./labels.ts";
import { PairedColumns } from "./paired-columns.tsx";
import { PlayerList } from "./players.tsx";
import { hourCount } from "./numbers.ts";

type Summary = ExploreResponse["current"];
type Metric = (typeof EXPLORE_METRICS)[number];

function formatMetric(metric: Metric, value: number | null): string {
  if (value === null) return "—";
  return metric === "activeHours" || metric === "connectedHours"
    ? hourCount(value)
    : formatInt(value);
}

function periodNames(data: ServerExploreResponse) {
  const length =
    1 +
    (Date.parse(data.current.to) - Date.parse(data.current.from)) / 86_400_000;
  return length === 7
    ? { current: "This week", previous: "Week before", noun: "week" }
    : {
        current: "These dates",
        previous: length === 1 ? "Day before" : `${String(length)} days before`,
        noun: "period",
      };
}

function Headline({
  data,
  metric,
}: {
  readonly data: ServerExploreResponse;
  readonly metric: Metric;
}) {
  const { previous } = data;
  const range = `${formatCalendarDayLabel(data.current.from)} to ${formatCalendarDayLabel(data.current.to)}`;
  return (
    <p className="serverHeadline">
      <b>{formatMetric(metric, data.current[metric])}</b>{" "}
      <span className="stormMuted">
        {METRIC_LABELS[metric].toLowerCase()}, {range}
        {previous === null
          ? `. No earlier period to compare: records began ${formatCalendarDayLabel(data.recordsSince)}.`
          : `; ${formatMetric(metric, previous[metric])} the ${periodNames(data).previous.toLowerCase()}`}
      </span>
    </p>
  );
}

const row = (period: string, summary: Summary) => [
  period,
  summary.from,
  summary.coverage,
  ...EXPLORE_METRICS.map((metric) => summary[metric]),
];

function dailyCsv(data: ServerExploreResponse) {
  return [
    [
      "period",
      "date",
      "coverage",
      "players",
      "new_players",
      "returning_players",
      "hours_played",
      "hours_connected",
      "sessions",
    ],
    ...data.days.map(({ current }) => row("current", current)),
    ...data.days.flatMap(({ previous }) =>
      previous === null ? [] : [row("previous", previous)],
    ),
  ];
}

/** A link to this view that keeps showing these dates. */
function CopyLink({ data }: { readonly data: ServerExploreResponse }) {
  const { href } = useServerAddress();
  const [message, setMessage] = useState("");
  async function copy() {
    const url = new URL(
      href(
        { range: undefined, from: data.current.from, to: data.current.to },
        "activity",
      ),
      location.origin,
    ).href;
    try {
      await navigator.clipboard.writeText(url);
      setMessage("Link copied.");
    } catch {
      setMessage(url);
    }
  }
  return (
    <>
      <button
        type="button"
        className="statsButton"
        onClick={() => {
          void copy();
        }}
      >
        Copy link to this view
      </button>
      <span role="status" className="serverMessage">
        {message}
      </span>
    </>
  );
}

function Comparison({
  data,
  metric,
}: {
  readonly data: ServerExploreResponse;
  readonly metric: Metric;
}) {
  const names = periodNames(data);
  return (
    <>
      <Headline data={data} metric={metric} />
      <PairedColumns
        label={`${METRIC_LABELS[metric]} each day`}
        current={names.current}
        previous={names.previous}
        days={data.days.map(({ current, previous }) => ({
          day: current.from,
          value: current[metric],
          before:
            previous === null
              ? null
              : { day: previous.from, value: previous[metric] },
        }))}
      />
    </>
  );
}

export function Compare() {
  const { params, set, href } = useServerAddress();
  const report = useServerReport("activity");
  const metric =
    EXPLORE_METRICS.find((id) => id === params.get("metric")) ?? "players";
  // A shared link that picked a day, page or order meant to show the list.
  const [open, setOpen] = useState(() =>
    ["day", "page", "sort", "milestone"].some((name) => params.has(name)),
  );
  const { data } = report;

  return (
    <>
      <Panel>
        <Filters since={data?.recordsSince}>
          <Select
            label="Show"
            value={metric}
            options={EXPLORE_METRICS.map((id) => ({
              value: id,
              label: METRIC_LABELS[id],
              ...(data === undefined
                ? {}
                : { detail: formatMetric(id, data.current[id]) }),
            }))}
            onChange={(next) => {
              set({ metric: next === "players" ? undefined : next });
            }}
          />
        </Filters>
        <QueryRegion query={report} label="Loading the comparison">
          {(loaded) => (
            <>
              <Comparison data={loaded} metric={metric} />
              <div className="serverActions">
                <CopyLink data={loaded} />
                <button
                  type="button"
                  className="statsButton"
                  onClick={() => {
                    downloadCsv(
                      `daily-${loaded.current.from}`,
                      dailyCsv(loaded),
                    );
                  }}
                >
                  Download CSV
                </button>
                <button
                  type="button"
                  className="statsButton"
                  aria-expanded={open}
                  onClick={() => {
                    setOpen(!open);
                  }}
                >
                  {open
                    ? "Hide the players"
                    : `See the ${formatCount(loaded.players.total, "player")}`}
                </button>
                {params.has("milestone") ? (
                  <SiteLink href={href({}, "coming-back")}>
                    Only one onboarding group is shown.
                  </SiteLink>
                ) : null}
                {params.has("day") ? (
                  <button
                    type="button"
                    className="statsButton"
                    onClick={() => {
                      set(CLEARED);
                    }}
                  >
                    Show all the dates
                  </button>
                ) : null}
              </div>
            </>
          )}
        </QueryRegion>
      </Panel>
      {open && data !== undefined ? (
        <PlayerList title="Players behind this number" data={data} days />
      ) : null}
    </>
  );
}
