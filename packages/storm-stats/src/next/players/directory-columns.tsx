import type { ReactNode } from "react";
import type { DataColumn } from "@shepherdjerred/storm-theme/react";
import type {
  ActivityGroup,
  PlayerSortField,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import type { DirectoryEntry } from "@shepherdjerred/storm-stats/shared/next/players-directory.ts";
import {
  PlayerLink,
  TownLink,
} from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import {
  formatCount,
  formatInt,
  formatKdr,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { formatPlayedHours, formatShortDay } from "./format.ts";
import { SORTS } from "./sort-labels.ts";

export const GROUP_LABELS: Readonly<Record<ActivityGroup, string>> = {
  regular: "Regulars",
  active: "Active",
  irregular: "Now and then",
  inactive: "Not lately",
};

/** The columns shown when the list is sorted by one of them. */
const USUAL = [
  "activePlaytime",
  "powerLevel",
  "advancements",
  "crystals",
] as const satisfies readonly PlayerSortField[];

function count(value: number | null): ReactNode {
  return value === null ? "–" : formatInt(value);
}

function homeCell({ home }: DirectoryEntry): ReactNode {
  if (home === null) return <span className="stormMuted">–</span>;
  if (home.kind === "camp" || home.name === null)
    return <span className="stormMuted">Camp</span>;
  return <TownLink name={home.name} />;
}

type Cell = (entry: DirectoryEntry, generatedAt: string) => ReactNode;

const CELLS: Readonly<Record<Exclude<PlayerSortField, "name">, Cell>> = {
  activePlaytime: (entry) => formatPlayedHours(entry.activeMs),
  connectedPlaytime: (entry) => formatPlayedHours(entry.connectedMs),
  sessions: (entry) => formatInt(entry.sessions),
  lastSeen: (entry, generatedAt) =>
    entry.online ? (
      <span className="playersOnline">Online</span>
    ) : (
      formatShortDay(entry.lastSeenAt, generatedAt)
    ),
  firstSeen: (entry, generatedAt) =>
    formatShortDay(entry.firstSeenAt, generatedAt),
  activityIndex: ({ activity }) =>
    activity === null ? "–" : GROUP_LABELS[activity.group],
  powerLevel: (entry) => count(entry.powerLevel),
  crystals: (entry) => count(entry.crystals),
  advancements: (entry) => count(entry.unlocks),
  blocksMined: (entry) => count(entry.blocksMined),
  questPoints: (entry) => count(entry.questPoints),
  rwfWins: (entry) => count(entry.rwfWins),
  pvpKills: ({ pvpKills, pvpDeaths }) => (
    <>
      {formatInt(pvpKills)}{" "}
      <span className="stormMuted">K/D {formatKdr(pvpKills, pvpDeaths)}</span>
    </>
  ),
};

const NETWORK_COLUMN: DataColumn<DirectoryEntry> = {
  key: "network",
  header: "Network",
  cell: ({ staff }) =>
    staff === undefined ? null : (
      <div className="playersNetwork">
        <div>{staff.countryName ?? staff.countryCode ?? "–"}</div>
        <div className="stormMuted">{staff.lastJoinAddress ?? "–"}</div>
        {staff.bouncesCount === 0 ? null : (
          <div className="stormMuted">
            {formatCount(staff.bouncesCount, "failed join")}
          </div>
        )}
      </div>
    ),
};

/**
 * The table's columns. The one it is sorted by is always among them; a phone
 * shows only that one, when they were last seen and their name.
 */
export function directoryColumns(options: {
  readonly sort: PlayerSortField;
  readonly narrow: boolean;
  readonly staff: boolean;
  readonly generatedAt: string;
}): readonly DataColumn<DirectoryEntry>[] {
  const { sort, narrow, staff, generatedAt } = options;
  const player: DataColumn<DirectoryEntry> = {
    key: "name",
    header: SORTS.name.header,
    rowHeader: true,
    sortable: "ascending",
    cell: (entry) => (
      <span className="playersName">
        <PlayerLink {...entry} />
        {narrow || entry.nickname === null ? null : (
          <span className="stormMuted">{entry.nickname}</span>
        )}
      </span>
    ),
  };
  const sorted = (
    field: Exclude<PlayerSortField, "name">,
  ): DataColumn<DirectoryEntry> => ({
    key: field,
    header: SORTS[field].header,
    align: "end",
    sortable: "descending",
    cell: (entry) => CELLS[field](entry, generatedAt),
  });
  const extra =
    sort === "name" ||
    sort === "lastSeen" ||
    USUAL.some((field) => field === sort)
      ? null
      : sort;
  if (narrow) {
    const main = sort === "name" || sort === "lastSeen" ? USUAL[0] : sort;
    return [player, sorted(main), sorted("lastSeen")];
  }
  return [
    player,
    { key: "home", header: "Home", cell: homeCell },
    ...USUAL.map((field) => sorted(field)),
    ...(extra === null ? [] : [sorted(extra)]),
    sorted("lastSeen"),
    ...(staff ? [NETWORK_COLUMN] : []),
  ];
}
