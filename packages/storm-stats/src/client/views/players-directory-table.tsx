import type { ReactNode } from "react";
import type {
  PlayerDirectoryRow,
  PlayerSortField,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  formatDurationMs,
  formatInt,
  formatKdr,
  formatRelativeTime,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import type {
  ColumnAccessor,
  SortDirection,
} from "@shepherdjerred/storm-stats/client/sort.ts";
import {
  ActivityGroupBadge,
  PlatformBadge,
  PlayerIdentityLink,
} from "@shepherdjerred/storm-stats/client/components/brand.tsx";
import {
  ResponsiveTable,
  SortableTh,
} from "@shepherdjerred/storm-stats/client/components/sortable-table.tsx";

/** Client-side sort for the staff query cohort, which arrives unsorted. */
export const DIRECTORY_ROW_ACCESSORS: Readonly<
  Record<PlayerSortField, ColumnAccessor<PlayerDirectoryRow>>
> = {
  name: { kind: "text", getValue: (row) => row.name },
  activityIndex: { kind: "number", getValue: (row) => row.activityIndex },
  activePlaytime: { kind: "number", getValue: (row) => row.activeMs },
  connectedPlaytime: { kind: "number", getValue: (row) => row.connectedMs },
  sessions: { kind: "number", getValue: (row) => row.sessionsCount },
  crystals: { kind: "number", getValue: (row) => row.crystals },
  powerLevel: { kind: "number", getValue: (row) => row.powerLevel },
  pvpKills: { kind: "number", getValue: (row) => row.pvpKills },
  advancements: { kind: "number", getValue: (row) => row.advancementsCount },
  rwfWins: { kind: "number", getValue: (row) => row.rwfWins },
  questPoints: { kind: "number", getValue: (row) => row.questPoints },
  blocksMined: { kind: "number", getValue: (row) => row.blocksMined },
  lastSeen: {
    kind: "number",
    getValue: (row) => Date.parse(row.lastSeenAt) || 0,
  },
  firstSeen: {
    kind: "number",
    getValue: (row) => Date.parse(row.firstSeenAt) || 0,
  },
};

export const DIRECTORY_ROW_LABELS: Readonly<Record<PlayerSortField, string>> = {
  name: "Player",
  activityIndex: "Activity",
  activePlaytime: "Active Playtime",
  connectedPlaytime: "Connected",
  sessions: "Sessions",
  crystals: "Crystals",
  powerLevel: "Skill Power",
  pvpKills: "PvP Kills",
  advancements: "Advancements",
  rwfWins: "S&D Wins",
  questPoints: "Quest Points",
  blocksMined: "Blocks Mined",
  lastSeen: "Last Seen",
  firstSeen: "First Seen",
};

function TownCell({ row }: { readonly row: PlayerDirectoryRow }) {
  if (row.townName === null) {
    return <span className="players-muted">—</span>;
  }
  return (
    <span>
      {row.townName}
      {row.townKind === "camp" ? (
        <>
          {" "}
          <span className="players-muted">(Camp)</span>
        </>
      ) : null}
    </span>
  );
}

/** Kills lead, because the column sorts by kills; K/D is the second line. */
function PvpCell({ row }: { readonly row: PlayerDirectoryRow }) {
  return (
    <span className="players-kd">
      <span className="players-kd-ratio">{formatInt(row.pvpKills)}</span>{" "}
      <span className="players-kd-split">
        K/D {formatKdr(row.pvpKills, row.pvpDeaths)}
      </span>
    </span>
  );
}

type DirectoryColumn = {
  readonly label: string;
  readonly sort?: PlayerSortField;
  readonly numeric?: boolean;
  /** Shown in the staff query cohort, which trims the progression columns. */
  readonly cohort: boolean;
  readonly staffOnly?: boolean;
  readonly render: (row: PlayerDirectoryRow) => ReactNode;
};

const DIRECTORY_COLUMNS: readonly DirectoryColumn[] = [
  {
    label: "Activity",
    sort: "activityIndex",
    cohort: true,
    render: (row) => (
      <ActivityGroupBadge group={row.activityGroup} index={row.activityIndex} />
    ),
  },
  {
    label: "Active Playtime",
    sort: "activePlaytime",
    numeric: true,
    cohort: true,
    render: (row) => <strong>{formatDurationMs(row.activeMs)}</strong>,
  },
  {
    label: "Connected",
    sort: "connectedPlaytime",
    numeric: true,
    cohort: true,
    render: (row) => formatDurationMs(row.connectedMs),
  },
  {
    label: "Sessions",
    sort: "sessions",
    numeric: true,
    cohort: true,
    render: (row) => formatInt(row.sessionsCount),
  },
  { label: "Town", cohort: true, render: (row) => <TownCell row={row} /> },
  {
    label: "Crystals",
    sort: "crystals",
    numeric: true,
    cohort: false,
    render: (row) => (
      <span className="pill pill-gold">{formatInt(row.crystals)}</span>
    ),
  },
  {
    label: "Skill Power",
    sort: "powerLevel",
    numeric: true,
    cohort: false,
    render: (row) => formatInt(row.powerLevel),
  },
  {
    label: "PvP Kills",
    sort: "pvpKills",
    numeric: true,
    cohort: false,
    render: (row) => <PvpCell row={row} />,
  },
  {
    label: "Platform",
    cohort: true,
    render: (row) => (
      <PlatformBadge platform={row.platform} version={row.clientVersion} />
    ),
  },
  {
    label: "Last Seen",
    sort: "lastSeen",
    cohort: true,
    render: (row) =>
      row.online ? (
        <span className="pill pill-regular">Online now</span>
      ) : (
        formatRelativeTime(row.lastSeenAt)
      ),
  },
  {
    label: "Network",
    cohort: true,
    staffOnly: true,
    render: (row) => (
      <>
        <div>{row.staff?.countryName ?? row.staff?.countryCode ?? "—"}</div>
        <div className="mono-code panel-subtitle">
          {row.staff?.lastJoinAddress ?? "—"}
        </div>
      </>
    ),
  },
  {
    label: "Bounces",
    numeric: true,
    cohort: true,
    staffOnly: true,
    render: (row) => formatInt(row.staff?.bouncesCount ?? 0),
  },
];

export function PlayersDirectoryTable({
  rows,
  caption,
  isStaff,
  cohort = false,
  directionFor,
  onSort,
}: {
  readonly rows: readonly PlayerDirectoryRow[];
  readonly caption: string;
  readonly isStaff: boolean;
  /** The staff query cohort: drops Crystals, Skill Power and PvP Kills. */
  readonly cohort?: boolean;
  readonly directionFor: (field: PlayerSortField) => SortDirection | undefined;
  readonly onSort: (field: PlayerSortField, label: string) => void;
}) {
  const columns = DIRECTORY_COLUMNS.filter(
    (column) =>
      (isStaff || column.staffOnly !== true) && (!cohort || column.cohort),
  );
  return (
    <ResponsiveTable caption={caption}>
      <thead>
        <tr>
          <SortableTh
            label="Player"
            direction={directionFor("name")}
            onActivate={() => {
              onSort("name", "Player");
            }}
          />
          {columns.map(({ label, sort, numeric }) =>
            sort === undefined ? (
              <th
                key={label}
                scope="col"
                className={numeric === true ? "num-col" : undefined}
              >
                {label}
              </th>
            ) : (
              <SortableTh
                key={label}
                label={label}
                numeric={numeric}
                direction={directionFor(sort)}
                onActivate={() => {
                  onSort(sort, label);
                }}
              />
            ),
          )}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.uuid}>
            <th scope="row">
              <PlayerIdentityLink
                uuid={row.uuid}
                name={row.name}
                skinHash={row.skinHash}
                nickname={row.nickname}
              />
            </th>
            {columns.map((column) => (
              <td
                key={column.label}
                data-label={column.label}
                className={column.numeric === true ? "num-col" : undefined}
              >
                {column.render(row)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </ResponsiveTable>
  );
}
