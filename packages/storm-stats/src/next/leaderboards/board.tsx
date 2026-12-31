import type { ReactNode } from "react";
import {
  DataTable,
  Panel,
  type DataColumn,
} from "@shepherdjerred/storm-theme/react";
import type { BoardRow } from "@shepherdjerred/storm-stats/shared/next/leaderboards.ts";
import { PlayerLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import { EmptyState } from "@shepherdjerred/storm-stats/next/ui/states.tsx";
import { formatValue, type BoardInfo } from "./boards.ts";
import { Podium } from "./podium.tsx";

type Row = BoardRow & { readonly place: number };

function columns(board: BoardInfo): DataColumn<Row>[] {
  const [unit] = board.unit;
  return [
    {
      key: "place",
      header: "Place",
      hideHeader: true,
      cell: (row) => row.place,
    },
    {
      key: "name",
      header: "Player",
      rowHeader: true,
      cell: ({ uuid, name, skinHash }) => (
        <PlayerLink uuid={uuid} name={name} skinHash={skinHash} />
      ),
    },
    ...board.columns.map(({ key, header, format }) => ({
      key,
      header,
      align: "end" as const,
      cell: (row: Row) => format(row.details[key] ?? null),
    })),
    {
      key: "value",
      header: unit.charAt(0).toUpperCase() + unit.slice(1),
      align: "end",
      cell: (row) => <b>{formatValue(row.value, board.decimals)}</b>,
    },
  ];
}

/**
 * The podium and the table. A board with other columns lists the top three
 * again, for their numbers.
 */
export function Board({
  rows,
  board,
  name,
  named,
}: {
  readonly rows: readonly BoardRow[];
  readonly board: BoardInfo;
  readonly name: string;
  /** Says which board this is, when the page's heading doesn't. */
  readonly named: boolean;
}): ReactNode {
  const placed = rows.map((row, index) => ({ ...row, place: index + 1 }));
  const listed = board.columns.length > 0 ? placed : placed.slice(3);
  const content =
    rows.length === 0 ? (
      <EmptyState>Nobody is on this board yet.</EmptyState>
    ) : (
      <>
        <Podium rows={rows} board={board} />
        {listed.length === 0 ? null : (
          <DataTable
            caption={`${name} places`}
            columns={columns(board)}
            rows={listed}
            rowKey={(row) => row.uuid}
            sort={{ column: "value", direction: "descending" }}
          />
        )}
      </>
    );
  if (named)
    return (
      <div className="leaderboardsBoard">
        <Panel title={name} flush>
          {content}
        </Panel>
      </div>
    );
  return rows.length === 0 ? (
    content
  ) : (
    <div className="stormPanel leaderboardsBoard">{content}</div>
  );
}
