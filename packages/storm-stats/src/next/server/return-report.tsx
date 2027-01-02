/** Returns of the players who joined in chosen dates: today's Explore. */
import {
  DataTable,
  type DataColumn,
  Panel,
  Select,
  StatTiles,
} from "@shepherdjerred/storm-theme/react";
import {
  HORIZONS,
  type Horizon,
} from "@shepherdjerred/storm-stats/shared/explore.ts";
import type { ServerExploreResponse } from "@shepherdjerred/storm-stats/shared/next/server-explore.ts";
import { DataPanel } from "@shepherdjerred/storm-stats/next/ui/data-panel.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import {
  formatCalendarDayLabel,
  formatCount,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { useServerAddress, useServerReport, type Changes } from "./address.ts";
import { downloadCsv } from "./csv.ts";
import { CLEARED, Filters } from "./filters.tsx";
import { HORIZON_LABELS, MILESTONE_LABELS } from "./labels.ts";
import { PlayerList } from "./players.tsx";
import { percentText } from "./numbers.ts";
import { rateCounts, rateText } from "./returns.ts";

const RESULTS = [
  { value: "returned", label: "Came back" },
  { value: "absent", label: "Didn't come back" },
  { value: "eligible", label: "Both" },
] as const;

const OUTCOMES = { yes: "Yes", no: "No", unknown: "Not known" } as const;

const CSV_RATE = [
  "returned",
  "eligible",
  "percent",
  "live",
  "pending",
  "unavailable",
] as const;

function cohortCsv({ cohorts }: ServerExploreResponse) {
  const rows = cohorts.flatMap(({ week, size, rates }) =>
    HORIZONS.map((key) => [
      week,
      size,
      key,
      ...CSV_RATE.map((field) => rates[key][field]),
    ]),
  );
  return [["week", "first_seen", "window", ...CSV_RATE], ...rows];
}

function Windows({ data }: { readonly data: ServerExploreResponse }) {
  const { href } = useServerAddress();
  return (
    <div className="serverRates">
      <StatTiles
        items={HORIZONS.map((key) => {
          const rate = data.rates[key];
          const earlier = data.previousRates?.[key].percent ?? null;
          const counts = rateCounts(rate);
          return {
            key,
            value: rateText(rate),
            label: `${HORIZON_LABELS[key]}${counts === "" ? "" : ` · ${counts}`}`,
            ...(earlier === null
              ? {}
              : { note: `${percentText(earlier)} before` }),
            ...(rate.eligible === 0
              ? {}
              : {
                  href: href(
                    { cohort: undefined, horizon: key, result: "eligible" },
                    "coming-back",
                  ),
                }),
          };
        })}
      />
    </div>
  );
}

function weekCell(row: ServerExploreResponse["cohorts"][number]) {
  return <span className="serverDate">{formatCalendarDayLabel(row.week)}</span>;
}

function CohortWindows({ data }: { readonly data: ServerExploreResponse }) {
  return (
    <details className="serverDetails">
      <summary>Every return window, by join week</summary>
      <DataTable
        caption="Returns by join week for every window"
        rows={data.cohorts}
        rowKey={(row) => row.week}
        columns={[
          {
            key: "week",
            header: "Week of",
            rowHeader: true,
            cell: weekCell,
          },
          {
            key: "size",
            header: "New",
            align: "end",
            cell: (row) => row.size,
          },
          ...HORIZONS.map((key) => ({
            key,
            header: HORIZON_LABELS[key],
            align: "end" as const,
            cell: (row: ServerExploreResponse["cohorts"][number]) =>
              rateText(row.rates[key]),
          })),
        ]}
      />
    </details>
  );
}

function StepLink({
  row,
  href,
}: {
  readonly row: ServerExploreResponse["comparisons"][number];
  readonly href: string;
}) {
  return (
    <SiteLink href={href}>
      {MILESTONE_LABELS[row.milestone]}: {OUTCOMES[row.outcome]}
    </SiteLink>
  );
}

function onboardingColumns(
  href: (changes: Changes) => string,
): DataColumn<ServerExploreResponse["comparisons"][number]>[] {
  return [
    {
      key: "step",
      header: "First step",
      rowHeader: true,
      cell: (row) => (
        <StepLink
          row={row}
          href={href({ milestone: row.milestone, outcome: row.outcome })}
        />
      ),
    },
    {
      key: "size",
      header: "Players",
      align: "end",
      cell: (row) => row.size,
    },
    {
      key: "d7",
      header: "Back on day 7",
      align: "end",
      cell: (row) => rateText(row.d7),
    },
  ];
}

function Onboarding({ data }: { readonly data: ServerExploreResponse }) {
  const { params, href } = useServerAddress();
  const rows = data.comparisons.filter((row) => row.size > 0);
  return (
    <DataPanel
      variant="minor"
      title="First steps and coming back a week later"
      hasData={rows.length > 0}
    >
      <p>
        Choose a group to see only its players. Town and quests are as of today,
        so this shows what goes together, not what causes it.
      </p>
      {params.has("milestone") ? (
        <p>
          <SiteLink href={href({ milestone: undefined, outcome: undefined })}>
            Show every group again
          </SiteLink>
        </p>
      ) : null}
      <DataTable
        caption="Day 7 returns by first steps"
        rows={rows}
        rowKey={(row) => `${row.milestone}-${row.outcome}`}
        columns={onboardingColumns((changes) => href(changes, "coming-back"))}
      />
    </DataPanel>
  );
}

function Chosen({ data }: { readonly data: ServerExploreResponse }) {
  const { params, set } = useServerAddress();
  const horizon = HORIZONS.find(
    (key: Horizon) => key === params.get("horizon"),
  );
  const cohort = params.get("cohort");
  // Choosing a first-step group opens its list too.
  if (horizon === undefined && cohort === null && !params.has("milestone"))
    return null;
  const title = [
    cohort === null
      ? "New players"
      : `Joined the week of ${formatCalendarDayLabel(cohort)}`,
    ...(horizon === undefined ? [] : [HORIZON_LABELS[horizon]]),
  ].join(" · ");
  return (
    <>
      <div className="serverActions">
        {horizon === undefined ? null : (
          <Select
            label="Show those who"
            value={
              RESULTS.find(({ value }) => value === params.get("result"))
                ?.value ?? "returned"
            }
            options={RESULTS}
            onChange={(result) => {
              set({ result });
            }}
          />
        )}
        <button
          type="button"
          className="statsButton"
          onClick={() => {
            set({ ...CLEARED, milestone: undefined, outcome: undefined });
          }}
        >
          Close the list
        </button>
      </div>
      <PlayerList title={title} data={data} />
    </>
  );
}

export function ReturnReport() {
  const report = useServerReport("retention");
  const { data } = report;
  return (
    <>
      <Panel
        variant="minor"
        title="Did new players come back?"
        note={
          data === undefined
            ? undefined
            : formatCount(data.current.newPlayers, "new player")
        }
      >
        <Filters since={data?.recordsSince} />
        <QueryRegion query={report} label="Loading returns">
          {(loaded) => (
            <>
              <Windows data={loaded} />
              <p className="stormMuted">
                Days are exact dates after joining. Weeks run Monday to Sunday
                after the join week.
              </p>
              {loaded.cohorts.length === 0 ? null : (
                <>
                  <CohortWindows data={loaded} />
                  <div className="serverActions">
                    <button
                      type="button"
                      className="statsButton"
                      onClick={() => {
                        downloadCsv(
                          `retention-${loaded.current.from}`,
                          cohortCsv(loaded),
                        );
                      }}
                    >
                      Download CSV
                    </button>
                  </div>
                </>
              )}
            </>
          )}
        </QueryRegion>
      </Panel>
      {data === undefined ? null : (
        <>
          <Chosen data={data} />
          <Onboarding data={data} />
        </>
      )}
    </>
  );
}
