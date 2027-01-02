/** Parts the three arena sections share. */
import type { ReactNode } from "react";
import { DataTable, type DataColumn } from "@shepherdjerred/storm-theme/react";
import type {
  BoardColumn,
  MinigamesQuery,
} from "@shepherdjerred/storm-stats/shared/minigames.ts";
import type { Fighter } from "@shepherdjerred/storm-stats/shared/next/games/runs.ts";
import { DataPanel } from "@shepherdjerred/storm-stats/next/ui/data-panel.tsx";
import { PlayerLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import { formatInt } from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { gamesHref, useShow, type GamesSectionId } from "./address.ts";

type PlayerRow = {
  readonly player: Fighter["player"];
  readonly runs: number;
};

/** The first columns of a sortable table of players' runs. */
export function runnerColumns<Row extends PlayerRow>(): DataColumn<Row>[] {
  return [
    {
      key: "name",
      header: "Player",
      rowHeader: true,
      sortable: "ascending",
      cell: (row) => <PlayerLink {...row.player} />,
    },
    {
      key: "runs",
      header: "Runs",
      align: "end",
      sortable: "descending",
      cell: (row) => formatInt(row.runs),
    },
  ];
}

const FIGHTER_COLUMNS: readonly DataColumn<Fighter>[] = [
  {
    key: "player",
    header: "Player",
    rowHeader: true,
    cell: (row) => <PlayerLink {...row.player} />,
  },
  {
    key: "runs",
    header: "Runs",
    align: "end",
    cell: (row) => formatInt(row.runs),
  },
  {
    key: "kills",
    header: "Kills",
    align: "end",
    cell: (row) => formatInt(row.kills),
  },
  {
    key: "deaths",
    header: "Deaths",
    align: "end",
    cell: (row) => formatInt(row.deaths),
  },
];

/** Hidden until runs record kills and deaths. */
export function Fighting({
  fighters,
  note,
}: {
  readonly fighters: readonly Fighter[];
  readonly note: string;
}): ReactNode {
  return (
    <DataPanel
      title="Kills and deaths"
      variant="minor"
      hasData={fighters.length > 0}
    >
      <DataTable
        caption="Kills and deaths"
        columns={FIGHTER_COLUMNS}
        rows={fighters}
        rowKey={(row) => row.player.uuid}
      />
      <p className="stormMuted gamesNote">{note}</p>
    </DataPanel>
  );
}

/** The sort and paging of a player table whose address names its board. */
export function useBoardSort(
  section: GamesSectionId,
  board: "arena" | "survival",
  query: MinigamesQuery,
  usual: BoardColumn,
) {
  const show = useShow();
  // Only this board's parameters apply to it.
  const own: MinigamesQuery = query.board === board ? query : { board: board };
  return {
    own,
    sort: {
      column: own.order ?? usual,
      direction: own.direction ?? "descending",
    },
    onSort: ({
      column,
      direction,
    }: {
      column: string;
      direction: "ascending" | "descending";
    }) => {
      const order = (["name", "runs", "bestWave", "xp"] as const).find(
        (key) => key === column,
      );
      show(gamesHref(section, { ...own, order, direction, page: undefined }));
    },
  };
}

export const partyWords = (others: number) =>
  others === 0
    ? "alone"
    : `with ${formatInt(others)} ${others === 1 ? "other" : "others"}`;
