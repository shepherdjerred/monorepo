import { Activity, Crown, Flame, Shield, Trophy } from "lucide-react";
import type { MinigamesOverviewResponse } from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import {
  formatArenaLabel,
  formatDateTime,
  formatDurationMs,
  formatInt,
  formatRelativeTime,
  formatTitleIdentifier,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { ResponsiveTable } from "@shepherdjerred/storm-stats/client/components/sortable-table.tsx";
import { KpiCard } from "./domain-shared.tsx";
import {
  ColosseumLeaderboard,
  SurvivalArenaLeaderboard,
} from "./minigames-arena-leaderboards.tsx";

function computeDurationMs(startedAt: string, endedAt: string): number {
  const startMs = Date.parse(startedAt);
  const endMs = Date.parse(endedAt);
  return Number.isNaN(startMs) || Number.isNaN(endMs)
    ? 0
    : Math.max(0, endMs - startMs);
}

/** Survival runs go on until the party falls, so they are never won or lost. */
function ArenaRunResult({
  run,
}: {
  readonly run: MinigamesOverviewResponse["arenaRecentRuns"][number];
}) {
  if (run.mode === "survival") {
    return "—";
  }
  return (
    <span className={run.victory ? "pill pill-group pill-regular" : "pill"}>
      {run.victory ? "Victory" : "Defeat"}
    </span>
  );
}

export function ArenaTabPanel({
  data,
}: {
  readonly data: MinigamesOverviewResponse;
}) {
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

      <ColosseumLeaderboard data={data} />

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
                      <ArenaRunResult run={run} />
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

        <SurvivalArenaLeaderboard data={data} />
      </div>
    </div>
  );
}
