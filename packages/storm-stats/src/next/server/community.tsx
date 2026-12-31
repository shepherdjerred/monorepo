/** Who plays together, what they use, and how long they stay. */
import { useContext } from "react";
import { DataTable, Panel, StatTiles } from "@shepherdjerred/storm-theme/react";
import type { ServerExploreResponse } from "@shepherdjerred/storm-stats/shared/next/server-explore.ts";
import { DataPanel } from "@shepherdjerred/storm-stats/next/ui/data-panel.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { ViewerRoleContext } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  formatCalendarDayLabel,
  formatDateTime,
  formatInt,
  formatPacificDay,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { useServerReport } from "./address.ts";
import { downloadCsv } from "./csv.ts";
import { StaffJoins } from "@shepherdjerred/storm-stats/next/staff/joins.tsx";
import { Filters } from "./filters.tsx";
import { featureLabel } from "./labels.ts";
import { decimalText } from "./numbers.ts";

function Together({ data }: { readonly data: ServerExploreResponse }) {
  const report = data.community;
  if (report === null) return null;
  const { friendships, playersWithFriends, playedTogether } = report;
  const items = [
    ...(playedTogether === null
      ? []
      : [
          {
            key: "together",
            value: formatInt(playedTogether),
            label: `of ${formatInt(report.sampled)} players shared a world with someone`,
          },
        ]),
    ...(report.townKnown === 0
      ? []
      : [
          {
            key: "town",
            value: formatInt(report.townMembers),
            label: `of ${formatInt(report.townKnown)} visitors are in a town`,
          },
        ]),
    ...(friendships === null
      ? []
      : [
          {
            key: "friendships",
            value: formatInt(friendships),
            label: "friendships today",
          },
        ]),
    ...(playersWithFriends === null
      ? []
      : [
          {
            key: "friends",
            value: formatInt(playersWithFriends),
            label: "players have a friend",
          },
        ]),
  ];
  return (
    <DataPanel
      variant="minor"
      title="Playing together"
      note={
        report.friendsUpdatedAt === null
          ? undefined
          : `Friends as of ${formatDateTime(report.friendsUpdatedAt)}`
      }
      hasData={items.length > 0}
    >
      <StatTiles items={items} />
    </DataPanel>
  );
}

function FeatureUse({ data }: { readonly data: ServerExploreResponse }) {
  const { features } = data;
  const actions = features.actions.filter((action) => action.users > 0);
  return (
    <DataPanel
      variant="minor"
      title="What players use"
      note={
        features.since === null
          ? undefined
          : `Counted since ${formatPacificDay(features.since)}`
      }
      hasData={features.coverage !== "unavailable" && actions.length > 0}
    >
      <DataTable
        caption="Feature use over the chosen dates"
        rows={actions}
        rowKey={(row) => `${row.feature}/${row.action}`}
        columns={[
          {
            key: "action",
            header: "Feature",
            rowHeader: true,
            cell: (row) => featureLabel(row.feature, row.action),
          },
          {
            key: "users",
            header: "Players",
            align: "end",
            cell: (row) => formatInt(row.users),
          },
          {
            key: "repeat",
            header: "Again another day",
            align: "end",
            cell: (row) => formatInt(row.repeatUsers),
          },
          {
            key: "events",
            header: "Times",
            align: "end",
            cell: (row) => formatInt(row.events),
          },
        ]}
      />
      <div className="serverActions">
        <button
          type="button"
          className="statsButton"
          onClick={() => {
            downloadCsv("features", [
              ["feature", "action", "players", "repeat_players", "events"],
              ...actions.map((row) => [
                row.feature,
                row.action,
                row.users,
                row.repeatUsers,
                row.events,
              ]),
            ]);
          }}
        >
          Download CSV
        </button>
      </div>
    </DataPanel>
  );
}

const number = (value: number | null) =>
  value === null ? "—" : decimalText(value);

function SessionStats({ data }: { readonly data: ServerExploreResponse }) {
  const report = data.engagement;
  if (report === null) return null;
  const rows = [
    { key: "length", label: "Minutes per visit", ...report.completedMinutes },
    {
      key: "ten",
      label: "Minutes until a new player has played 10",
      ...report.activationMinutes,
    },
    { key: "power", label: "Power level", ...report.powerLevel },
    { key: "quests", label: "Quests finished", ...report.quests },
  ].filter((row) => row.samples > 0);
  const absences = [
    {
      key: "back",
      label: "came back after 30 days away",
      ...report.reactivated,
    },
    { key: "gone", label: "haven't returned in 30 days", ...report.noReturn },
  ].filter((entry) => entry.eligible > 0);
  return (
    <DataPanel
      variant="minor"
      title="Visits and progress"
      hasData={rows.length > 0 || absences.length > 0}
    >
      <DataTable
        caption="Visit length and progress over the chosen dates"
        rows={rows}
        rowKey={(row) => row.key}
        columns={[
          {
            key: "label",
            header: "Measure",
            rowHeader: true,
            cell: (row) => row.label,
          },
          {
            key: "median",
            header: "Middle",
            align: "end",
            cell: (row) => number(row.median),
          },
          {
            key: "p90",
            header: "9 in 10 under",
            align: "end",
            cell: (row) => number(row.p90),
          },
          {
            key: "samples",
            header: "Counted",
            align: "end",
            cell: (row) => formatInt(row.samples),
          },
        ]}
      />
      {absences.length === 0 ? null : (
        <StatTiles
          items={absences.map((entry) => ({
            key: entry.key,
            value: `${formatInt(entry.players)} of ${formatInt(entry.eligible)}`,
            label: entry.label,
          }))}
        />
      )}
    </DataPanel>
  );
}

function Joins({ data }: { readonly data: ServerExploreResponse }) {
  const { joins } = data;
  if (joins === null || joins.sessions === 0) return null;
  return (
    <Panel
      variant="minor"
      title="Joins"
      note={`${formatCalendarDayLabel(data.current.from)} to ${formatCalendarDayLabel(data.current.to)}`}
    >
      <StatTiles
        items={[
          {
            key: "joins",
            value: formatInt(joins.sessions),
            label: "joins, return visits included",
          },
          {
            key: "first",
            value: formatInt(joins.firstJoins),
            label: "first joins",
          },
        ]}
      />
    </Panel>
  );
}

export function Community() {
  const report = useServerReport("community");
  const staff = useContext(ViewerRoleContext) === "staff";
  return (
    <>
      <Panel>
        <Filters since={report.data?.recordsSince} players={false} />
      </Panel>
      <QueryRegion query={report} label="Loading the community">
        {(data) => (
          <>
            <Together data={data} />
            <FeatureUse data={data} />
            <SessionStats data={data} />
            {staff ? (
              <StaffJoins from={data.current.from} to={data.current.to} />
            ) : (
              <Joins data={data} />
            )}
          </>
        )}
      </QueryRegion>
    </>
  );
}
