import type { ReactNode } from "react";
import type { MinigamesOverviewResponse } from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import {
  formatArenaLabel,
  formatInt,
  formatTitleIdentifier,
} from "@shepherdjerred/storm-stats/client/format.ts";
import {
  groupRows,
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

type ArenaLeaderRow = MinigamesOverviewResponse["arenaLeaders"][number];
type SurvivalArenaLeaderRow =
  MinigamesOverviewResponse["survivalArenaLeaders"][number];

const ARENA_LEADER_ACCESSORS: Readonly<
  Record<
    "name" | "bestWave" | "runs" | "victories" | "vaultsClaimed",
    ColumnAccessor<ArenaLeaderRow>
  >
> = {
  name: { kind: "text", getValue: (row) => row.name },
  bestWave: { kind: "number", getValue: (row) => row.bestWave },
  runs: { kind: "number", getValue: (row) => row.runs },
  victories: { kind: "number", getValue: (row) => row.victories },
  vaultsClaimed: { kind: "number", getValue: (row) => row.vaultsClaimed },
};

const SURVIVAL_ARENA_ACCESSORS: Readonly<
  Record<"name" | "runs" | "xp", ColumnAccessor<SurvivalArenaLeaderRow>>
> = {
  name: { kind: "text", getValue: (row) => row.name },
  runs: { kind: "number", getValue: (row) => row.runs },
  xp: { kind: "number", getValue: (row) => row.xp },
};

type RankedArenaGroup<Row> = {
  readonly label: string;
  readonly rows: readonly Row[];
  readonly ranks: ReadonlyMap<Row, number>;
};

/** Players are placed within their arena: waves in one say nothing of another. */
function arenaGroups<Row>(
  rows: readonly Row[],
  arenaOf: (row: Row) => string,
  rank: (rows: readonly Row[]) => ReadonlyMap<Row, number>,
): readonly RankedArenaGroup<Row>[] {
  return groupRows(rows, (row) => formatArenaLabel(arenaOf(row))).map(
    (group) => ({ ...group, ranks: rank(group.rows) }),
  );
}

function ArenaGroup<Row extends { readonly name: string }>({
  group,
  columns,
  children,
}: {
  readonly group: RankedArenaGroup<Row>;
  readonly columns: number;
  readonly children: (row: Row) => ReactNode;
}) {
  return (
    <tbody>
      <tr className="group-row">
        <th scope="rowgroup" colSpan={columns}>
          {group.label} <FindMeResult rows={group.rows} ranks={group.ranks} />
        </th>
      </tr>
      {group.rows.map((row) => children(row))}
    </tbody>
  );
}

export function ColosseumLeaderboard({
  data,
}: {
  readonly data: MinigamesOverviewResponse;
}) {
  const colosseumSort = useClientTableSort({
    rows: data.arenaLeaders,
    initial: { column: "bestWave", direction: "descending" },
    accessors: ARENA_LEADER_ACCESSORS,
    labels: {
      name: "Player",
      bestWave: "Best Wave",
      runs: "Runs",
      victories: "Full Clears",
      vaultsClaimed: "Vaults",
    },
  });

  const colosseumGroups = arenaGroups(
    colosseumSort.sortedRows,
    (row) => row.arena,
    (group) =>
      rankRows(
        group,
        colosseumSort.sortState,
        ARENA_LEADER_ACCESSORS,
        (row) => row.bestWave,
      ),
  );

  return (
    <div className="panel">
      <div className="panel-header">
        <h2>Colosseum 72-Wave Leaderboard</h2>
        <span className="panel-subtitle">
          Best wave, runs, full clears, daily vaults &amp; favorite class
        </span>
      </div>
      {colosseumSort.sortedRows.length === 0 ? (
        <p className="panel-subtitle">No Colosseum records yet.</p>
      ) : (
        <ResponsiveTable caption="Colosseum 72-wave leaderboard">
          <thead>
            <tr>
              <RankTh />
              <SortableTh
                label="Player"
                {...colosseumSort.headerProps("name")}
              />
              <SortableTh
                label="Best Wave"
                numeric
                {...colosseumSort.headerProps("bestWave")}
              />
              <SortableTh
                label="Runs"
                numeric
                {...colosseumSort.headerProps("runs")}
              />
              <SortableTh
                label="Victories"
                numeric
                {...colosseumSort.headerProps("victories")}
              />
              <SortableTh
                label="Vaults"
                numeric
                {...colosseumSort.headerProps("vaultsClaimed")}
              />
              <th scope="col">Favorite Class</th>
            </tr>
          </thead>
          {colosseumGroups.map((group) => (
            <ArenaGroup key={group.label} group={group} columns={7}>
              {(row) => (
                <RankedRow
                  key={row.uuid}
                  name={row.name}
                  rank={group.ranks.get(row)}
                >
                  <PlayerRowHeader
                    uuid={row.uuid}
                    name={row.name}
                    skinHash={row.skinHash}
                  />
                  <td data-label="Best Wave" className="num-col">
                    <strong>Wave {formatInt(row.bestWave)}</strong>
                  </td>
                  <td data-label="Runs" className="num-col">
                    {formatInt(row.runs)}
                  </td>
                  <td data-label="Victories" className="num-col">
                    {formatInt(row.victories)}
                  </td>
                  <td data-label="Vaults" className="num-col">
                    {formatInt(row.vaultsClaimed)}
                  </td>
                  <td data-label="Favorite Class">
                    {row.favoriteClass === null
                      ? "—"
                      : formatTitleIdentifier(row.favoriteClass)}
                  </td>
                </RankedRow>
              )}
            </ArenaGroup>
          ))}
        </ResponsiveTable>
      )}
    </div>
  );
}

export function SurvivalArenaLeaderboard({
  data,
}: {
  readonly data: MinigamesOverviewResponse;
}) {
  const survivalSort = useClientTableSort({
    rows: data.survivalArenaLeaders,
    initial: { column: "xp", direction: "descending" },
    accessors: SURVIVAL_ARENA_ACCESSORS,
    labels: {
      name: "Player",
      runs: "Runs",
      xp: "Survival XP",
    },
  });

  const survivalGroups = arenaGroups(
    survivalSort.sortedRows,
    (row) => row.arenaId,
    (group) =>
      rankRows(
        group,
        survivalSort.sortState,
        SURVIVAL_ARENA_ACCESSORS,
        (row) => row.xp,
      ),
  );

  return (
    <div className="panel">
      <div className="panel-header">
        <h2>Settlement / Rustworks Survival Arena</h2>
        <span className="panel-subtitle">
          Survival runs, XP &amp; highest event reached
        </span>
      </div>
      {survivalSort.sortedRows.length === 0 ? (
        <p className="panel-subtitle">
          No Survival Arena progress recorded yet.
        </p>
      ) : (
        <ResponsiveTable
          caption="Settlement and Rustworks Survival Arena leaderboard"
          compact
        >
          <thead>
            <tr>
              <RankTh />
              <SortableTh
                label="Player"
                {...survivalSort.headerProps("name")}
              />
              <SortableTh
                label="Runs"
                numeric
                {...survivalSort.headerProps("runs")}
              />
              <SortableTh
                label="XP"
                numeric
                {...survivalSort.headerProps("xp")}
              />
              <th scope="col">Best Event</th>
            </tr>
          </thead>
          {survivalGroups.map((group) => (
            <ArenaGroup key={group.label} group={group} columns={5}>
              {(row) => (
                <RankedRow
                  key={row.uuid}
                  name={row.name}
                  rank={group.ranks.get(row)}
                >
                  <PlayerRowHeader
                    uuid={row.uuid}
                    name={row.name}
                    skinHash={row.skinHash}
                  />
                  <td data-label="Runs" className="num-col">
                    {formatInt(row.runs)}
                  </td>
                  <td data-label="XP" className="num-col">
                    <strong>{formatInt(row.xp)}</strong>
                  </td>
                  <td data-label="Best Event">
                    {row.bestEvent === null
                      ? "—"
                      : formatTitleIdentifier(row.bestEvent)}
                  </td>
                </RankedRow>
              )}
            </ArenaGroup>
          ))}
        </ResponsiveTable>
      )}
    </div>
  );
}
