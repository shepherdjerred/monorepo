import {
  DataTable,
  Panel,
  StatTiles,
  type DataColumn,
} from "@shepherdjerred/storm-theme/react";
import type { PlayerDirectoryRow } from "@shepherdjerred/storm-stats/shared/contract.ts";
import type { StaffQueryResponse } from "@shepherdjerred/storm-stats/shared/staff-contract.ts";
import { useNarrow } from "@shepherdjerred/storm-stats/next/server/narrow.ts";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import {
  activityGroupLabel,
  formatCount,
  formatDateTime,
  formatDurationMs,
  formatInt,
  formatPlatform,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { useSorted, type SortValue } from "./sort.ts";
import { hoursText } from "@shepherdjerred/storm-stats/next/server/numbers.ts";

const VALUES: Readonly<Record<string, SortValue<PlayerDirectoryRow>>> = {
  name: (row) => row.name,
  activity: (row) => row.activityIndex,
  active: (row) => row.activeMs,
  connected: (row) => row.connectedMs,
  sessions: (row) => row.sessionsCount,
  seen: (row) => row.lastSeenAt,
  bounces: (row) => row.staff?.bouncesCount ?? 0,
};

function playerCell(row: PlayerDirectoryRow) {
  return (
    <>
      <SiteLink href={`/player/${encodeURIComponent(row.name)}`}>
        {row.name}
      </SiteLink>
      {row.nickname === null ? null : (
        <span className="stormMuted"> {row.nickname}</span>
      )}
    </>
  );
}

const COLUMNS: readonly DataColumn<PlayerDirectoryRow>[] = [
  {
    key: "name",
    header: "Player",
    rowHeader: true,
    sortable: "ascending",
    cell: playerCell,
  },
  {
    key: "activity",
    header: "Activity",
    sortable: "descending",
    cell: (row) =>
      `${activityGroupLabel(row.activityGroup)} (${formatInt(row.activityIndex)})`,
  },
  {
    key: "active",
    header: "Played",
    align: "end",
    sortable: "descending",
    cell: (row) => formatDurationMs(row.activeMs),
  },
  {
    key: "connected",
    header: "Connected",
    align: "end",
    sortable: "descending",
    cell: (row) => formatDurationMs(row.connectedMs),
  },
  {
    key: "sessions",
    header: "Visits",
    align: "end",
    sortable: "descending",
    cell: (row) => formatInt(row.sessionsCount),
  },
  {
    key: "town",
    header: "Town",
    cell: (row) =>
      row.townName === null
        ? "—"
        : `${row.townName}${row.townKind === "camp" ? " (camp)" : ""}`,
  },
  {
    key: "platform",
    header: "Platform",
    cell: (row) => formatPlatform(row.platform, row.clientVersion),
  },
  {
    key: "seen",
    header: "Last seen",
    sortable: "descending",
    cell: (row) => (
      <span className="staffSeen">
        {row.online ? "Online now" : formatDateTime(row.lastSeenAt)}
      </span>
    ),
  },
  {
    key: "country",
    header: "Country",
    cell: (row) => row.staff?.countryName ?? row.staff?.countryCode ?? "—",
  },
  {
    key: "address",
    header: "Join address",
    cell: (row) => (
      <span className="staffCode">{row.staff?.lastJoinAddress ?? "—"}</span>
    ),
  },
  {
    key: "bounces",
    header: "Refused",
    align: "end",
    sortable: "descending",
    cell: (row) => formatInt(row.staff?.bouncesCount ?? 0),
  },
];

export function QueryResults({ data }: { readonly data: StaffQueryResponse }) {
  const narrow = useNarrow();
  const { summary } = data;
  const table = useSorted(data.players, VALUES, "active");
  // A phone keeps the name, the hours and whatever is sorted.
  const columns = narrow
    ? COLUMNS.filter(({ key }) =>
        ["name", "active", table.sort.column].includes(key),
      )
    : COLUMNS;
  return (
    <>
      <Panel>
        <StatTiles
          items={[
            {
              key: "matched",
              value: formatInt(summary.matchedPlayers),
              label: "players matched",
              note: formatCount(summary.totalSessions, "visit"),
            },
            {
              key: "hours",
              value: hoursText(summary.totalActiveHours),
              label: "played",
              note: `${hoursText(summary.meanActiveHours)} each on average, ${hoursText(summary.totalConnectedHours)} connected`,
            },
            {
              key: "regular",
              value: formatInt(summary.regularCount),
              label: "regular",
              note: `${formatInt(summary.activeCount)} active, ${formatInt(summary.irregularCount)} irregular, ${formatInt(summary.inactiveCount)} not lately`,
            },
          ]}
        />
      </Panel>
      <Panel variant="minor" title="Matched players">
        <DataTable
          caption="Matched players"
          empty="No players match these filters."
          rows={table.rows}
          rowKey={(row) => row.uuid}
          columns={columns}
          sort={table.sort}
          onSort={table.onSort}
        />
      </Panel>
    </>
  );
}
