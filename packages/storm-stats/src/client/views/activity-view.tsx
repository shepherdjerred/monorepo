import {
  cohortPath,
  returnWeek,
} from "@shepherdjerred/storm-stats/client/retention.ts";
import { SpaLink } from "@shepherdjerred/storm-stats/client/components/spa-link.tsx";
import { Sparkles, UserCheck, Users } from "lucide-react";
import type { RetentionCohortRow } from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  OnlineActivityResponseSchema,
  type OnlineActivityResponse,
} from "@shepherdjerred/storm-stats/shared/activity-contract.ts";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  formatCount,
  formatInt,
  formatMinutes,
  formatPercent,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import type { ColumnAccessor } from "@shepherdjerred/storm-stats/client/sort.ts";
import { renderQueryGate } from "@shepherdjerred/storm-stats/client/components/brand.tsx";
import {
  DailyPlayersChart,
  DailyPlaytimeChart,
} from "@shepherdjerred/storm-stats/client/components/charts-line.tsx";
import {
  ActivityCalendarHeatmap,
  PacificPunchcard,
  PlayerbaseHealthCard,
} from "@shepherdjerred/storm-stats/client/components/charts-matrix.tsx";
import { NewPlayerJourneyPanel } from "@shepherdjerred/storm-stats/client/views/new-player-journey-panel.tsx";
import {
  ResponsiveTable,
  SortableTh,
  useClientTableSort,
} from "@shepherdjerred/storm-stats/client/components/sortable-table.tsx";
import { PageHeader } from "@shepherdjerred/storm-stats/client/components/page-header.tsx";

type CohortSortKey =
  | "cohortWeek"
  | "newPlayers"
  | "week1Percent"
  | "week2Percent"
  | "week4Percent";

function cohortAccessors(
  today: string,
): Readonly<Record<CohortSortKey, ColumnAccessor<RetentionCohortRow>>> {
  return {
    cohortWeek: { kind: "text", getValue: (row) => row.cohortWeek },
    newPlayers: { kind: "number", getValue: (row) => row.newPlayers },
    week1Percent: {
      kind: "number",
      getValue: (row) => returnWeek(row, 1, today).percent,
    },
    week2Percent: {
      kind: "number",
      getValue: (row) => returnWeek(row, 2, today).percent,
    },
    week4Percent: {
      kind: "number",
      getValue: (row) => returnWeek(row, 4, today).percent,
    },
  };
}

const COHORT_LABELS: Readonly<Record<CohortSortKey, string>> = {
  cohortWeek: "Cohort Week",
  newPlayers: "New Players",
  week1Percent: "Week +1",
  week2Percent: "Week +2",
  week4Percent: "Week +4",
};

function retentionBadgeClass(pct: number): string {
  if (pct >= 40) {
    return "pill pill-regular";
  }
  if (pct >= 20) {
    return "pill pill-active";
  }
  return pct >= 8 ? "pill pill-irregular" : "pill pill-inactive";
}

export function ActivityView() {
  const query = useApiQuery("/api/v1/trends", OnlineActivityResponseSchema);

  return (
    <div className="stack-lg">
      <PageHeader>
        <div>
          <h1 id="page-heading" tabIndex={-1}>
            Online Activity &amp; Retention
          </h1>
          <p className="page-subtitle">
            180-day player trends, Pacific time punchcard, multi-month activity
            calendar, the new-player journey, and weekly new-player cohort
            retention.
          </p>
        </div>
        <div className="page-meta">Timezone: America/Los_Angeles</div>
      </PageHeader>

      {renderQueryGate(query, "Loading activity & retention…", (data) => (
        <ActivityContent data={data} />
      ))}
    </div>
  );
}

function ActivityContent({ data }: { readonly data: OnlineActivityResponse }) {
  const { firstSessionEngagement } = data;

  return (
    <div className="stack-lg">
      <div className="grid-2">
        <div className="panel">
          <div className="panel-header">
            <h2>First-Session Engagement</h2>
            <span className="panel-subtitle">
              10+ active minutes conversion benchmark
            </span>
          </div>
          <div className="kpi-grid">
            <div className="kpi-card">
              <div className="kpi-label">
                <span>10+ Min Conversion</span>
                <Sparkles size={16} aria-hidden="true" />
              </div>
              <div className="kpi-value">
                {formatPercent(firstSessionEngagement.tenMinutePercent, 1)}
              </div>
              <div className="kpi-detail">
                <strong>
                  {formatInt(firstSessionEngagement.reachedTenActiveMinutes)}
                </strong>{" "}
                of{" "}
                {formatCount(
                  firstSessionEngagement.completedFirstSessions,
                  "completed first session",
                )}
              </div>
            </div>

            <div className="kpi-card">
              <div className="kpi-label">
                <span>Mean First Active Time</span>
                <UserCheck size={16} aria-hidden="true" />
              </div>
              <div className="kpi-value">
                {formatMinutes(firstSessionEngagement.meanActiveMinutes)}
              </div>
              <div className="kpi-detail">
                Across{" "}
                <Users
                  size={13}
                  aria-hidden="true"
                  style={{ verticalAlign: "-2px" }}
                />{" "}
                {formatCount(
                  firstSessionEngagement.completedFirstSessions,
                  "newcomer",
                )}
              </div>
            </div>
          </div>
        </div>

        <PlayerbaseHealthCard groups={data.playerbaseGroups} />
      </div>

      <NewPlayerJourneyPanel journey={data.newPlayerJourney} />

      <div className="grid-2">
        <div className="panel">
          <div className="panel-header">
            <h2>180-Day Unique vs New vs Returning</h2>
            <span className="panel-subtitle">Daily active roster mix</span>
          </div>
          <DailyPlayersChart
            points={data.dailySeries180d}
            caption="180-day daily unique, returning, and new players"
          />
        </div>

        <div className="panel">
          <div className="panel-header">
            <h2>180-Day Connected vs Active Playtime</h2>
            <span className="panel-subtitle">Server hours per day</span>
          </div>
          <DailyPlaytimeChart
            points={data.dailySeries180d}
            caption="180-day daily connected and active playtime hours"
          />
        </div>
      </div>

      <div className="panel">
        <div className="panel-header">
          <h2>24×7 Pacific Time Punchcard</h2>
          <span className="panel-subtitle">
            Monday–Sunday × 00:00–23:00 community peak hours
          </span>
        </div>
        <PacificPunchcard cells={data.punchcard} />
      </div>

      <div className="panel">
        <div className="panel-header">
          <h2>Activity Calendar Heatmap</h2>
          <span className="panel-subtitle">
            Daily active playtime intensity across the past year
          </span>
        </div>
        <ActivityCalendarHeatmap
          days={data.calendar730d}
          caption="Server daily active playtime heatmap"
          exploreDays
          maxDays={371}
        />
      </div>

      <CohortRetentionSection
        cohorts={data.retentionCohorts}
        today={new Intl.DateTimeFormat("en-CA", {
          timeZone: data.timeZone,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).format(new Date(data.generatedAt))}
      />
    </div>
  );
}

function CohortRetentionSection({
  cohorts,
  today,
}: {
  readonly today: string;
  readonly cohorts: readonly RetentionCohortRow[];
}) {
  const { sortedRows, toggleColumn, directionFor } = useClientTableSort({
    rows: cohorts,
    initial: { column: "cohortWeek", direction: "descending" },
    accessors: cohortAccessors(today),
    labels: COHORT_LABELS,
  });

  return (
    <div className="panel">
      <div className="panel-header">
        <h2>Weekly New-Player Cohort Retention</h2>
        <span className="panel-subtitle">
          <SpaLink href="/explore?section=retention&range=90d">
            Compare cohorts and daily returns
          </SpaLink>
        </span>
      </div>

      <p>
        Each row starts on Monday in Pacific time. Partial weeks are still in
        progress. Pending weeks haven’t started.
      </p>
      {sortedRows.length === 0 ? (
        <p className="panel-subtitle">No weekly retention cohorts yet.</p>
      ) : (
        <ResponsiveTable caption="Weekly new-player cohort retention rates">
          <thead>
            <tr>
              <SortableTh
                label="Cohort Week"
                direction={directionFor("cohortWeek")}
                onActivate={() => {
                  toggleColumn("cohortWeek");
                }}
              />
              <SortableTh
                label="New Players"
                numeric
                direction={directionFor("newPlayers")}
                onActivate={() => {
                  toggleColumn("newPlayers");
                }}
              />
              <SortableTh
                label="Week +1"
                numeric
                direction={directionFor("week1Percent")}
                onActivate={() => {
                  toggleColumn("week1Percent");
                }}
              />
              <SortableTh
                label="Week +2"
                numeric
                direction={directionFor("week2Percent")}
                onActivate={() => {
                  toggleColumn("week2Percent");
                }}
              />
              <SortableTh
                label="Week +4"
                numeric
                direction={directionFor("week4Percent")}
                onActivate={() => {
                  toggleColumn("week4Percent");
                }}
              />
            </tr>
          </thead>
          <tbody>
            {sortedRows.map((row) => (
              <tr key={row.cohortWeek}>
                <th scope="row" className="mono">
                  <SpaLink href={cohortPath(row.cohortWeek, today)}>
                    {row.cohortWeek}
                  </SpaLink>
                </th>
                <td data-label="New Players" className="num-col">
                  <strong>{formatInt(row.newPlayers)}</strong>
                </td>
                {([1, 2, 4] as const).map((week) => {
                  const cell = returnWeek(row, week, today);
                  return (
                    <td
                      key={week}
                      data-label={"Week +" + String(week)}
                      className="num-col"
                    >
                      {cell.percent === null ? (
                        <span className="panel-subtitle">
                          {cell.status === "Empty"
                            ? "No players"
                            : "Pending · " + cell.start}
                        </span>
                      ) : (
                        <>
                          <SpaLink
                            href={cohortPath(row.cohortWeek, today, week)}
                          >
                            <span className={retentionBadgeClass(cell.percent)}>
                              {formatPercent(cell.percent, 1)}
                            </span>{" "}
                            ({formatInt(cell.retained)})
                          </SpaLink>
                          {cell.status === "Partial" && (
                            <span className="panel-subtitle"> · Partial</span>
                          )}
                        </>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </ResponsiveTable>
      )}
    </div>
  );
}
