import { Activity, Crown, Flame, Shield, Trophy } from "lucide-react";
import type { MinigamesOverviewResponse } from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import {
  formatArenaLabel,
  formatDateTime,
  formatDurationMs,
  formatInt,
  formatRelativeTime,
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

type ArenaLeaderRow = MinigamesOverviewResponse["arenaLeaders"][number];
type SurvivalArenaLeaderRow =
  MinigamesOverviewResponse["survivalArenaLeaders"][number];

const ARENA_LEADER_ACCESSORS: Readonly<
  Record<
    "name" | "arena" | "bestWave" | "runs" | "victories" | "vaultsClaimed",
    ColumnAccessor<ArenaLeaderRow>
  >
> = {
  name: { kind: "text", getValue: (row) => row.name },
  arena: { kind: "text", getValue: (row) => row.arena },
  bestWave: { kind: "number", getValue: (row) => row.bestWave },
  runs: { kind: "number", getValue: (row) => row.runs },
  victories: { kind: "number", getValue: (row) => row.victories },
  vaultsClaimed: { kind: "number", getValue: (row) => row.vaultsClaimed },
};

const SURVIVAL_ARENA_ACCESSORS: Readonly<
  Record<
    "name" | "arenaId" | "runs" | "xp",
    ColumnAccessor<SurvivalArenaLeaderRow>
  >
> = {
  name: { kind: "text", getValue: (row) => row.name },
  arenaId: { kind: "text", getValue: (row) => row.arenaId },
  runs: { kind: "number", getValue: (row) => row.runs },
  xp: { kind: "number", getValue: (row) => row.xp },
};

function computeDurationMs(startedAt: string, endedAt: string): number {
  const startMs = Date.parse(startedAt);
  const endMs = Date.parse(endedAt);
  return Number.isNaN(startMs) || Number.isNaN(endMs)
    ? 0
    : Math.max(0, endMs - startMs);
}

export function ArenaTabPanel({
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
      arena: "Arena",
      bestWave: "Best Wave",
      runs: "Runs",
      victories: "Full Clears",
      vaultsClaimed: "Vaults",
    },
  });

  const survivalSort = useClientTableSort({
    rows: data.survivalArenaLeaders,
    initial: { column: "xp", direction: "descending" },
    accessors: SURVIVAL_ARENA_ACCESSORS,
    labels: {
      name: "Player",
      arenaId: "Arena",
      runs: "Runs",
      xp: "Survival XP",
    },
  });

  const { arenaKpis } = data;

  return (
    <div className="stack-lg">
      <section aria-label="Mob Arena highlights" className="kpi-grid">
        <KpiCard
          label="Total Runs"
          value={formatInt(arenaKpis.totalRuns)}
          detail="Completed Mob Arena & Survival runs"
          icon={<Shield size={16} aria-hidden="true" />}
        />
        <KpiCard
          label="Full Clears"
          value={formatInt(arenaKpis.totalVictories)}
          detail="72-wave Colosseum victories"
          icon={<Trophy size={16} aria-hidden="true" />}
        />
        <KpiCard
          label="Highest Wave"
          value={formatInt(arenaKpis.highestWave)}
          detail="Deepest Colosseum wave reached"
          icon={<Flame size={16} aria-hidden="true" />}
        />
        <KpiCard
          label="Daily Vaults"
          value={formatInt(arenaKpis.totalVaultsClaimed)}
          detail="Arena reward vaults claimed"
          icon={<Crown size={16} aria-hidden="true" />}
        />
        <KpiCard
          label="Active Runs"
          value={formatInt(arenaKpis.activeRuns)}
          detail="Parties currently fighting"
          icon={<Activity size={16} aria-hidden="true" />}
        />
      </section>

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
                <SortableTh
                  label="Player"
                  {...colosseumSort.headerProps("name")}
                />
                <SortableTh
                  label="Arena"
                  {...colosseumSort.headerProps("arena")}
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
            <tbody>
              {colosseumSort.sortedRows.map((row) => (
                <tr key={`${row.arena}-${row.uuid}`}>
                  <PlayerRowHeader
                    uuid={row.uuid}
                    name={row.name}
                    skinHash={row.skinHash}
                  />
                  <td data-label="Arena">{formatArenaLabel(row.arena)}</td>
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
                </tr>
              ))}
            </tbody>
          </ResponsiveTable>
        )}
      </div>

      <div className="grid-2">
        <div className="panel">
          <div className="panel-header">
            <h2>Recent Arena Runs</h2>
            <span className="panel-subtitle">
              Latest Colosseum &amp; Survival runs
            </span>
          </div>
          {data.arenaRecentRuns.length === 0 ? (
            <p className="panel-subtitle">No recent arena runs recorded.</p>
          ) : (
            <ResponsiveTable caption="Recent Mob Arena runs" compact>
              <thead>
                <tr>
                  <th scope="col">Arena</th>
                  <th scope="col">Mode</th>
                  <th scope="col" className="num-col">
                    Waves
                  </th>
                  <th scope="col">Result</th>
                  <th scope="col" className="num-col">
                    Ominous
                  </th>
                  <th scope="col" className="num-col">
                    Players
                  </th>
                  <th scope="col">When</th>
                </tr>
              </thead>
              <tbody>
                {data.arenaRecentRuns.map((run) => (
                  <tr key={run.runId}>
                    <th scope="row">{formatArenaLabel(run.arenaId)}</th>
                    <td data-label="Mode">
                      <span className="pill">
                        {formatTitleIdentifier(run.mode)}
                      </span>
                    </td>
                    <td data-label="Waves" className="num-col">
                      <strong>{formatInt(run.wavesCleared)}</strong>
                    </td>
                    <td data-label="Result">
                      <span
                        className={
                          run.victory ? "pill pill-group pill-regular" : "pill"
                        }
                      >
                        {run.victory ? "Victory" : "Defeat"}
                      </span>
                    </td>
                    <td data-label="Ominous" className="num-col">
                      {run.ominousTier > 0
                        ? `Tier ${formatInt(run.ominousTier)}`
                        : "—"}
                    </td>
                    <td data-label="Players" className="num-col">
                      {formatInt(run.playerCount)}
                    </td>
                    <td
                      data-label="When"
                      title={`${formatDateTime(run.endedAt)} (${formatDurationMs(computeDurationMs(run.startedAt, run.endedAt))})`}
                    >
                      {formatRelativeTime(run.endedAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </ResponsiveTable>
          )}
        </div>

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
                  <SortableTh
                    label="Player"
                    {...survivalSort.headerProps("name")}
                  />
                  <SortableTh
                    label="Arena"
                    {...survivalSort.headerProps("arenaId")}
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
              <tbody>
                {survivalSort.sortedRows.map((row) => (
                  <tr key={`${row.arenaId}-${row.uuid}`}>
                    <PlayerRowHeader
                      uuid={row.uuid}
                      name={row.name}
                      skinHash={row.skinHash}
                    />
                    <td data-label="Arena">{formatArenaLabel(row.arenaId)}</td>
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
