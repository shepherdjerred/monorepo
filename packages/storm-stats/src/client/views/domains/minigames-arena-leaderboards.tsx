import type { ReactNode } from "react";
import type { MinigamesOverviewResponse } from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import {
  formatArenaLabel,
  formatInt,
  formatTitleIdentifier,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { groupRows } from "@shepherdjerred/storm-stats/client/sort.ts";
import { PlayerRowHeader } from "@shepherdjerred/storm-stats/client/components/brand.tsx";
import {
  ResponsiveTable,
  SortableTh,
} from "@shepherdjerred/storm-stats/client/components/sortable-table.tsx";
import {
  FindMeResult,
  RankTh,
  RankedRow,
} from "@shepherdjerred/storm-stats/client/components/find-me.tsx";

import { BoardTools, boardRanks, useBoard } from "./minigames-leaderboard.tsx";

type RankedArenaGroup<Row> = {
  readonly label: string;
  readonly rows: readonly Row[];
  readonly ranks: ReadonlyMap<Row, number>;
};

/** Players are placed within their arena: waves in one say nothing of another. */
function arenaGroups<Row>(
  rows: readonly Row[],
  arenaOf: (row: Row) => string,
  ranks: ReadonlyMap<Row, number>,
): readonly RankedArenaGroup<Row>[] {
  return groupRows(rows, (row) => formatArenaLabel(arenaOf(row))).map(
    (group) => ({ ...group, ranks }),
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
          {group.label}{" "}
          <FindMeResult paged rows={group.rows} ranks={group.ranks} />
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
  const colosseumSort = useBoard("arena", data.boards?.arena);
  const colosseumGroups = arenaGroups(
    data.arenaLeaders,
    (row) => row.arena,
    boardRanks(
      data.arenaLeaders,
      colosseumSort.meta,
      (row) => row.bestWave,
      (row) => row.arena,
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
      <BoardTools controls={colosseumSort} />
      {data.arenaLeaders.length === 0 ? (
        <p className="panel-subtitle">No matching Colosseum records.</p>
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
  const survivalSort = useBoard("survival", data.boards?.survival);
  const survivalGroups = arenaGroups(
    data.survivalArenaLeaders,
    (row) => row.arenaId,
    boardRanks(
      data.survivalArenaLeaders,
      survivalSort.meta,
      (row) => row.xp,
      (row) => row.arenaId,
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
      <BoardTools controls={survivalSort} />
      {data.survivalArenaLeaders.length === 0 ? (
        <p className="panel-subtitle">No matching Survival Arena records.</p>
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
