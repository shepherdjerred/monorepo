import { useMemo } from "react";
import {
  rankRows,
  type ColumnAccessor,
} from "@shepherdjerred/storm-stats/client/sort.ts";
import { PlayerRowHeader } from "@shepherdjerred/storm-stats/client/components/brand.tsx";
import {
  ResponsiveTable,
  SortableTh,
  useClientTableSort,
} from "@shepherdjerred/storm-stats/client/components/sortable-table.tsx";
import {
  FindMeResult,
  RankTh,
  RankedRow,
} from "@shepherdjerred/storm-stats/client/components/find-me.tsx";
import type { LeaderboardColumn } from "@shepherdjerred/storm-stats/client/views/leaderboard-columns.ts";

export function PlayerLeaderboardPanel<
  Row extends {
    readonly uuid: string;
    readonly name: string;
    readonly skinHash: string | null;
  },
>({
  title,
  subtitle,
  caption,
  emptyText,
  playerLabel = "Player",
  rows,
  initialColumn,
  columns,
  compact = false,
}: {
  readonly title: string;
  readonly subtitle: string;
  readonly caption: string;
  readonly emptyText: string;
  readonly playerLabel?: string;
  readonly rows: readonly Row[];
  readonly initialColumn: string;
  readonly columns: readonly LeaderboardColumn<Row>[];
  readonly compact?: boolean;
}) {
  const { accessors, labels, measure } = useMemo(() => {
    const acc: Record<string, ColumnAccessor<Row>> = {
      name: { kind: "text", getValue: (row) => row.name },
    };
    const lbl: Record<string, string> = { name: playerLabel };
    for (const col of columns) {
      if (col.getValue !== undefined) {
        acc[col.key] = { kind: "number", getValue: col.getValue };
        lbl[col.key] = col.label;
      }
    }
    const main = columns.find((col) => col.key === initialColumn)?.getValue;
    if (main === undefined) {
      throw new Error(`Leaderboard column ${initialColumn} has no value`);
    }
    return { accessors: acc, labels: lbl, measure: main };
  }, [columns, initialColumn, playerLabel]);

  const { sortedRows, sortState, headerProps } = useClientTableSort({
    rows,
    initial: { column: initialColumn, direction: "descending" },
    accessors,
    labels,
  });

  const ranks = rankRows(rows, sortState, accessors, measure);

  return (
    <div className="panel">
      <div className="panel-header">
        <h2>{title}</h2>
        <span className="panel-subtitle">{subtitle}</span>
        <FindMeResult rows={rows} ranks={ranks} />
      </div>
      {sortedRows.length === 0 ? (
        <p className="panel-subtitle">{emptyText}</p>
      ) : (
        <ResponsiveTable caption={caption} compact={compact}>
          <thead>
            <tr>
              <RankTh />
              <SortableTh label={playerLabel} {...headerProps("name")} />
              {columns.map((col) =>
                col.getValue === undefined ? (
                  <th key={col.key} scope="col">
                    {col.label}
                  </th>
                ) : (
                  <SortableTh
                    key={col.key}
                    label={col.label}
                    numeric={col.numeric}
                    {...headerProps(col.key)}
                  />
                ),
              )}
            </tr>
          </thead>
          <tbody>
            {sortedRows.map((row) => (
              <RankedRow key={row.uuid} name={row.name} rank={ranks.get(row)}>
                <PlayerRowHeader
                  uuid={row.uuid}
                  name={row.name}
                  skinHash={row.skinHash}
                />
                {columns.map((col) => (
                  <td
                    key={col.key}
                    data-label={col.label}
                    className={
                      col.cellClassName ??
                      (col.numeric === true ? "num-col" : undefined)
                    }
                  >
                    {col.render(row)}
                  </td>
                ))}
              </RankedRow>
            ))}
          </tbody>
        </ResponsiveTable>
      )}
    </div>
  );
}
