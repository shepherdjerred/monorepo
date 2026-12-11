import { Activity, Crosshair, Flame, Swords, Users } from "lucide-react";
import type { MinigamesOverviewResponse } from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import type { RwfMapSnapshot } from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import {
  formatDecimal,
  formatDurationMs,
  formatInt,
  formatPercent,
  formatTitleIdentifier,
} from "@shepherdjerred/storm-stats/client/format.ts";
import type { ColumnAccessor } from "@shepherdjerred/storm-stats/client/sort.ts";
import { PlayerRowHeader } from "@shepherdjerred/storm-stats/client/components/brand.tsx";
import {
  ResponsiveTable,
  SortableTh,
  useClientTableSort,
} from "@shepherdjerred/storm-stats/client/components/sortable-table.tsx";
import { KpiCard } from "./domain-shared.tsx";
import { RwfRecentMatchesPanel } from "./minigames-rwf-matches.tsx";

type RwfLeaderRow = MinigamesOverviewResponse["rwfLeaders"][number];
type RwfKitRow = MinigamesOverviewResponse["rwfKits"][number];

function rwfCoreAccessors<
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

const RWF_LEADER_ACCESSORS: Readonly<
  Record<
    | "name"
    | "matches"
    | "wins"
    | "winRate"
    | "kills"
    | "kdr"
    | "bestWinStreak"
    | "bestKillstreak"
    | "arms"
    | "accuracyPercent"
    | "kitsOwned",
    ColumnAccessor<RwfLeaderRow>
  >
> = {
  name: { kind: "text", getValue: (row) => row.name },
  ...rwfCoreAccessors<RwfLeaderRow>(),
  bestWinStreak: { kind: "number", getValue: (row) => row.bestWinStreak },
  bestKillstreak: { kind: "number", getValue: (row) => row.bestKillstreak },
  arms: { kind: "number", getValue: (row) => row.arms + row.defuses },
  accuracyPercent: { kind: "number", getValue: (row) => row.accuracyPercent },
  kitsOwned: { kind: "number", getValue: (row) => row.kitsOwned },
};

const RWF_KIT_ACCESSORS: Readonly<
  Record<
    "kit" | "matches" | "wins" | "winRate" | "kills" | "kdr" | "uniquePlayers",
    ColumnAccessor<RwfKitRow>
  >
> = {
  kit: { kind: "text", getValue: (row) => row.kit },
  ...rwfCoreAccessors<RwfKitRow>(),
  uniquePlayers: { kind: "number", getValue: (row) => row.uniquePlayers },
};

const RWF_MAP_ACCESSORS: Readonly<
  Record<
    | "mapId"
    | "matches"
    | "redWins"
    | "avgDurationMs"
    | "totalKills"
    | "totalArms",
    ColumnAccessor<RwfMapSnapshot>
  >
> = {
  mapId: { kind: "text", getValue: (row) => row.mapId },
  matches: { kind: "number", getValue: (row) => row.matches },
  redWins: { kind: "number", getValue: (row) => row.redWins },
  avgDurationMs: { kind: "number", getValue: (row) => row.avgDurationMs },
  totalKills: { kind: "number", getValue: (row) => row.totalKills },
  totalArms: {
    kind: "number",
    getValue: (row) => row.totalArms + row.totalDefuses,
  },
};

export function RwfTabPanel({
  data,
}: {
  readonly data: MinigamesOverviewResponse;
}) {
  const leaderSort = useClientTableSort({
    rows: data.rwfLeaders,
    initial: { column: "wins", direction: "descending" },
    accessors: RWF_LEADER_ACCESSORS,
    labels: {
      name: "Player",
      matches: "Matches",
      wins: "W–L",
      winRate: "Win%",
      kills: "K/D/A",
      kdr: "KDR",
      bestWinStreak: "Best Win Streak",
      bestKillstreak: "Best Killstreak",
      arms: "Arms / Defuses",
      accuracyPercent: "Accuracy%",
      kitsOwned: "Kits",
    },
  });

  const kitSort = useClientTableSort({
    rows: data.rwfKits,
    initial: { column: "matches", direction: "descending" },
    accessors: RWF_KIT_ACCESSORS,
    labels: {
      kit: "Kit",
      matches: "Matches",
      wins: "Wins",
      winRate: "Win%",
      kills: "K/D/A",
      kdr: "KDR",
      uniquePlayers: "Players",
    },
  });

  const mapSort = useClientTableSort({
    rows: data.rwfMaps,
    initial: { column: "matches", direction: "descending" },
    accessors: RWF_MAP_ACCESSORS,
    labels: {
      mapId: "Map",
      matches: "Matches",
      redWins: "Red / Blue / Draw",
      avgDurationMs: "Avg Duration",
      totalKills: "Kills",
      totalArms: "Arms / Defuses",
    },
  });

  const { rwfKpis } = data;

  return (
    <div className="stack-lg">
      <section aria-label="Search and Destroy summary" className="kpi-grid">
        <KpiCard
          label="Total Matches"
          value={formatInt(rwfKpis.totalMatches)}
          detail="Completed Search & Destroy rounds"
          icon={<Swords size={16} aria-hidden="true" />}
        />
        <KpiCard
          label="Total Kills"
          value={formatInt(rwfKpis.totalKills)}
          detail="Lifetime eliminations across all maps"
          icon={<Crosshair size={16} aria-hidden="true" />}
        />
        <KpiCard
          label="Arms / Defuses"
          value={`${formatInt(rwfKpis.totalArms)} / ${formatInt(rwfKpis.totalDefuses)}`}
          detail="Objective bomb plants and defusals"
          icon={<Flame size={16} aria-hidden="true" />}
        />
        <KpiCard
          label="Unique Players"
          value={formatInt(rwfKpis.uniquePlayers)}
          detail="Distinct fighters recorded"
          icon={<Users size={16} aria-hidden="true" />}
        />
        <KpiCard
          label="Active Matches"
          value={formatInt(rwfKpis.activeMatches)}
          detail="Matches currently underway"
          icon={<Activity size={16} aria-hidden="true" />}
        />
      </section>

      <div className="panel">
        <div className="panel-header">
          <h2>Search &amp; Destroy Career Leaderboard</h2>
          <span className="panel-subtitle">
            Lifetime match records, streaks, objectives &amp; accuracy
          </span>
        </div>
        {leaderSort.sortedRows.length === 0 ? (
          <p className="panel-subtitle">No RWF career stats recorded yet.</p>
        ) : (
          <ResponsiveTable caption="Search and Destroy career leaderboard">
            <thead>
              <tr>
                <SortableTh
                  label="Player"
                  {...leaderSort.headerProps("name")}
                />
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
              {leaderSort.sortedRows.map((row) => (
                <tr key={row.uuid}>
                  <PlayerRowHeader
                    uuid={row.uuid}
                    name={row.name}
                    skinHash={row.skinHash}
                  />
                  <td data-label="Matches" className="num-col">
                    {formatInt(row.matches)}
                  </td>
                  <td data-label="W–L" className="num-col mono">
                    <strong>{formatInt(row.wins)}</strong>–
                    {formatInt(row.losses)}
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
                </tr>
              ))}
            </tbody>
          </ResponsiveTable>
        )}
      </div>

      <RwfRecentMatchesPanel matches={data.rwfRecentMatches} />

      <div className="grid-2">
        <div className="panel">
          <div className="panel-header">
            <h2>24-Kit Meta</h2>
            <span className="panel-subtitle">
              Pick rate, win rate &amp; combat efficiency per kit
            </span>
          </div>
          {kitSort.sortedRows.length === 0 ? (
            <p className="panel-subtitle">No kit usage recorded yet.</p>
          ) : (
            <ResponsiveTable caption="Search and Destroy kit meta" compact>
              <thead>
                <tr>
                  <SortableTh label="Kit" {...kitSort.headerProps("kit")} />
                  <SortableTh
                    label="Matches"
                    numeric
                    {...kitSort.headerProps("matches")}
                  />
                  <SortableTh
                    label="Win%"
                    numeric
                    {...kitSort.headerProps("winRate")}
                  />
                  <SortableTh
                    label="K/D/A"
                    numeric
                    {...kitSort.headerProps("kills")}
                  />
                  <SortableTh
                    label="KDR"
                    numeric
                    {...kitSort.headerProps("kdr")}
                  />
                  <SortableTh
                    label="Players"
                    numeric
                    {...kitSort.headerProps("uniquePlayers")}
                  />
                </tr>
              </thead>
              <tbody>
                {kitSort.sortedRows.map((row) => (
                  <tr key={row.kit}>
                    <th scope="row">{formatTitleIdentifier(row.kit)}</th>
                    <td data-label="Matches" className="num-col">
                      {formatInt(row.matches)}
                    </td>
                    <td data-label="Win%" className="num-col">
                      <strong>{formatPercent(row.winRate, 1)}</strong>
                    </td>
                    <td data-label="K/D/A" className="num-col mono">
                      {formatInt(row.kills)}/{formatInt(row.deaths)}/
                      {formatInt(row.assists)}
                    </td>
                    <td data-label="KDR" className="num-col">
                      {formatDecimal(row.kdr, 2)}
                    </td>
                    <td data-label="Players" className="num-col">
                      {formatInt(row.uniquePlayers)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </ResponsiveTable>
          )}
        </div>

        <div className="panel">
          <div className="panel-header">
            <h2>31-Map Stats</h2>
            <span className="panel-subtitle">
              Red/Blue balance, duration &amp; objective activity
            </span>
          </div>
          {mapSort.sortedRows.length === 0 ? (
            <p className="panel-subtitle">No map telemetry recorded yet.</p>
          ) : (
            <ResponsiveTable
              caption="Search and Destroy map statistics"
              compact
            >
              <thead>
                <tr>
                  <SortableTh label="Map" {...mapSort.headerProps("mapId")} />
                  <SortableTh
                    label="Matches"
                    numeric
                    {...mapSort.headerProps("matches")}
                  />
                  <SortableTh
                    label="Red / Blue / Draw"
                    numeric
                    {...mapSort.headerProps("redWins")}
                  />
                  <SortableTh
                    label="Avg Duration"
                    numeric
                    {...mapSort.headerProps("avgDurationMs")}
                  />
                  <SortableTh
                    label="Kills"
                    numeric
                    {...mapSort.headerProps("totalKills")}
                  />
                  <SortableTh
                    label="Arms / Defuses"
                    numeric
                    {...mapSort.headerProps("totalArms")}
                  />
                </tr>
              </thead>
              <tbody>
                {mapSort.sortedRows.map((row) => (
                  <tr key={row.mapId}>
                    <th scope="row">{formatTitleIdentifier(row.mapId)}</th>
                    <td data-label="Matches" className="num-col">
                      <strong>{formatInt(row.matches)}</strong>
                    </td>
                    <td data-label="Red / Blue / Draw" className="num-col mono">
                      {formatInt(row.redWins)} / {formatInt(row.blueWins)} /{" "}
                      {formatInt(row.draws)}
                    </td>
                    <td data-label="Avg Duration" className="num-col">
                      {formatDurationMs(row.avgDurationMs)}
                    </td>
                    <td data-label="Kills" className="num-col">
                      {formatInt(row.totalKills)}
                    </td>
                    <td data-label="Arms / Defuses" className="num-col mono">
                      {formatInt(row.totalArms)} / {formatInt(row.totalDefuses)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </ResponsiveTable>
          )}
        </div>
      </div>
    </div>
  );
}
