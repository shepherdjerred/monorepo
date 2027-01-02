/** Who returns after joining, and how active everyone is. */
import { Loaded } from "@shepherdjerred/loaded";
import {
  BarList,
  DataTable,
  type DataColumn,
} from "@shepherdjerred/storm-theme/react";
import {
  ACTIVITY_GROUPS,
  type RetentionCohortRow,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import { DataPanel } from "@shepherdjerred/storm-stats/next/ui/data-panel.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import { formatCalendarDayLabel } from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { useServerAddress, useServerReport } from "./address.ts";
import { CLEARED } from "./filters.tsx";
import { useTrends } from "./history.tsx";
import { GROUP_LABELS } from "./labels.ts";
import { useNarrow } from "./narrow.ts";
import { plusDays, RETURN_WEEKS, weekReturn } from "./returns.ts";
import { ReturnReport } from "./return-report.tsx";

function WeekLink({
  row,
  href,
}: {
  readonly row: RetentionCohortRow;
  readonly href: string;
}) {
  return (
    <SiteLink className="serverDate" href={href}>
      {formatCalendarDayLabel(row.cohortWeek)}
    </SiteLink>
  );
}

function ReturnCell({
  text,
  href,
}: {
  readonly text: string;
  readonly href: string;
}) {
  return text === "Too soon" || text === "—" ? (
    <span className="stormMuted">{text}</span>
  ) : (
    <SiteLink href={href}>{text}</SiteLink>
  );
}

function cohortColumns({
  today,
  narrow,
  players,
}: {
  readonly today: string;
  readonly narrow: boolean;
  readonly players: (week: string, horizon?: string) => string;
}): DataColumn<RetentionCohortRow>[] {
  return [
    {
      key: "week",
      header: "Week of",
      rowHeader: true,
      cell: (row) => <WeekLink row={row} href={players(row.cohortWeek)} />,
    },
    {
      key: "new",
      header: narrow ? "New" : "New players",
      align: "end",
      cell: (row) => row.newPlayers,
    },
    ...RETURN_WEEKS.map((week) => ({
      key: `week-${String(week)}`,
      header: narrow
        ? `${String(week)} wk`
        : `After ${String(week)} ${week === 1 ? "week" : "weeks"}`,
      align: "end" as const,
      cell: (row: RetentionCohortRow) => (
        <ReturnCell
          text={weekReturn(row, week, today)}
          href={players(row.cohortWeek, `w${String(week)}`)}
        />
      ),
    })),
  ];
}

function Cohorts({
  rows,
  today,
}: {
  readonly rows: readonly RetentionCohortRow[];
  readonly today: string;
}) {
  const { href } = useServerAddress();
  const narrow = useNarrow();
  const yesterday = plusDays(today, -1);
  /** The players of one join week, in the list below. */
  const players = (week: string, horizon?: string) => {
    const end = plusDays(week, 6);
    return href(
      {
        ...CLEARED,
        range: undefined,
        from: week,
        to: end > yesterday ? (week > yesterday ? week : yesterday) : end,
        cohort: week,
        horizon,
        result: horizon === undefined ? undefined : "returned",
      },
      "coming-back",
    );
  };
  return (
    <div className="serverCohorts">
      <DataTable
        caption="Players who returned, by the week they joined"
        rows={rows}
        rowKey={(row) => row.cohortWeek}
        columns={cohortColumns({ today, narrow, players })}
      />
    </div>
  );
}

export function ComingBack() {
  const trends = useTrends();
  const report = useServerReport("retention");
  const since = report.data?.recordsSince;
  const data = Loaded.getOrElse(trends.state, undefined);
  // A week that began before the records counts from their first day on.
  const rows = (data?.retentionCohorts ?? [])
    .filter(
      (row) =>
        since !== undefined &&
        row.newPlayers > 0 &&
        plusDays(row.cohortWeek, 6) >= since,
    )
    .toReversed();
  const groups = data?.playerbaseGroups;
  return (
    <>
      <QueryRegion query={trends} label="Loading who came back">
        {() => (
          <>
            <DataPanel
              variant="minor"
              title="Players who returned, by the week they joined"
              hasData={rows.length > 0}
            >
              <Cohorts rows={rows} today={report.data?.today ?? ""} />
            </DataPanel>
            <DataPanel
              variant="minor"
              title="How active everyone is"
              hasData={
                groups !== undefined &&
                ACTIVITY_GROUPS.some((group) => groups[group] > 0)
              }
            >
              <BarList
                rows={ACTIVITY_GROUPS.map((group) => ({
                  key: group,
                  label: GROUP_LABELS[group],
                  value: groups?.[group] ?? 0,
                }))}
              />
            </DataPanel>
          </>
        )}
      </QueryRegion>
      <ReturnReport />
    </>
  );
}
