import type { MinigamesOverviewResponse } from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import {
  formatDecimal,
  formatInt,
  formatPercent,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import type { ColumnAccessor } from "@shepherdjerred/storm-stats/client/sort.ts";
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

export function rwfCoreAccessors<
  T extends {
    readonly matches: number;
    readonly wins: number;
    readonly winRate: number;
    readonly kills: number;
    readonly kdr: number;
  },
>(): Readonly<
  Record<"matches" | "wins" | "winRate" | "kills" | "kdr", ColumnAccessor<T>>
> {
  return {
    matches: { kind: "number", getValue: (row) => row.matches },
    wins: { kind: "number", getValue: (row) => row.wins },
    winRate: { kind: "number", getValue: (row) => row.winRate },
    kills: { kind: "number", getValue: (row) => row.kills },
    kdr: { kind: "number", getValue: (row) => row.kdr },
  };
}

export function RwfCareerLeaderboard({
  data,
}: {
  readonly data: MinigamesOverviewResponse;
}) {
  const leaderSort = useBoard("rwf", data.boards?.rwf);
  const leaderRanks = boardRanks(
    data.rwfLeaders,
    leaderSort.meta,
    (row) => row.wins,
  );
  return (
    <div className="panel">
      <div className="panel-header">
        <h2>Search &amp; Destroy Career Leaderboard</h2>
        <span className="panel-subtitle">
          Lifetime match records, streaks, objectives &amp; accuracy
        </span>
        <FindMeResult paged rows={data.rwfLeaders} ranks={leaderRanks} />
      </div>
      <BoardTools controls={leaderSort} />
      {data.rwfLeaders.length === 0 ? (
        <p className="panel-subtitle">No matching career records.</p>
      ) : (
        <ResponsiveTable caption="Search and Destroy career leaderboard">
          <thead>
            <tr>
              <RankTh />
              <SortableTh label="Player" {...leaderSort.headerProps("name")} />
              <SortableTh
                label="Matches"
                numeric
                {...leaderSort.headerProps("matches")}
              />
              <SortableTh
                label="W–L"
                numeric
                {...leaderSort.headerProps("wins")}
              />
              <SortableTh
                label="Win%"
                numeric
                {...leaderSort.headerProps("winRate")}
              />
              <SortableTh
                label="K/D/A"
                numeric
                {...leaderSort.headerProps("kills")}
              />
              <SortableTh
                label="KDR"
                numeric
                {...leaderSort.headerProps("kdr")}
              />
              <SortableTh
                label="Win Streak"
                numeric
                {...leaderSort.headerProps("bestWinStreak")}
              />
              <SortableTh
                label="Killstreak"
                numeric
                {...leaderSort.headerProps("bestKillstreak")}
              />
              <SortableTh
                label="Arms / Defuses"
                numeric
                {...leaderSort.headerProps("arms")}
              />
              <SortableTh
                label="Accuracy"
                numeric
                {...leaderSort.headerProps("accuracyPercent")}
              />
              <SortableTh
                label="Kits"
                numeric
                {...leaderSort.headerProps("kitsOwned")}
              />
            </tr>
          </thead>
          <tbody>
            {data.rwfLeaders.map((row) => (
              <RankedRow
                key={row.uuid}
                name={row.name}
                rank={leaderRanks.get(row)}
              >
                <PlayerRowHeader
                  uuid={row.uuid}
                  name={row.name}
                  skinHash={row.skinHash}
                />
                <td data-label="Matches" className="num-col">
                  {formatInt(row.matches)}
                </td>
                <td data-label="W–L" className="num-col mono">
                  <strong>{formatInt(row.wins)}</strong>–{formatInt(row.losses)}
                </td>
                <td data-label="Win%" className="num-col">
                  {formatPercent(row.winRate, 1)}
                </td>
                <td data-label="K/D/A" className="num-col mono">
                  {formatInt(row.kills)}/{formatInt(row.deaths)}/
                  {formatInt(row.assists)}
                </td>
                <td data-label="KDR" className="num-col">
                  <strong>{formatDecimal(row.kdr, 2)}</strong>
                </td>
                <td data-label="Win Streak" className="num-col">
                  {formatInt(row.bestWinStreak)}
                </td>
                <td data-label="Killstreak" className="num-col">
                  {formatInt(row.bestKillstreak)}
                </td>
                <td data-label="Arms / Defuses" className="num-col mono">
                  {formatInt(row.arms)} / {formatInt(row.defuses)}
                </td>
                <td data-label="Accuracy" className="num-col">
                  {formatPercent(row.accuracyPercent, 1)}
                </td>
                <td data-label="Kits" className="num-col">
                  {formatInt(row.kitsOwned)}
                </td>
              </RankedRow>
            ))}
          </tbody>
        </ResponsiveTable>
      )}
    </div>
  );
}
