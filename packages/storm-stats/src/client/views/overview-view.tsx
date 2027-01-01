import { CloudLightning, Moon, Server, Swords } from "lucide-react";
import {
  ServerOverviewResponseSchema,
  type OnlinePlayerView,
  type ServerHealthLatest,
  type ServerOverviewResponse,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  formatCount,
  formatDateTime,
  formatDecimal,
  formatDurationMs,
  formatHours,
  formatInt,
  formatPing,
  formatRelativeTime,
  formatWorldMode,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { formatMoonPhase } from "@shepherdjerred/storm-stats/web/format-minecraft.ts";
import { playerProfilePathFor } from "@shepherdjerred/storm-stats/client/router.ts";
import { displayPlayerName } from "@shepherdjerred/storm-stats/shared/player-name.ts";
import { PlayerAvatar } from "@shepherdjerred/storm-stats/web/player-head.tsx";
import { renderQueryGate } from "@shepherdjerred/storm-stats/client/components/brand.tsx";
import {
  DailyPlayersChart,
  DailyPlaytimeChart,
} from "@shepherdjerred/storm-stats/client/components/charts-line.tsx";
import {
  PlayerbaseHealthCard,
  ShareBreakdownPanel,
} from "@shepherdjerred/storm-stats/client/components/charts-matrix.tsx";
import { SessionsAccordion } from "@shepherdjerred/storm-stats/client/components/sessions-accordion.tsx";
import { SpaLink } from "@shepherdjerred/storm-stats/client/components/spa-link.tsx";
import { PageHeader } from "@shepherdjerred/storm-stats/client/components/page-header.tsx";

import { OverviewActivity, OverviewDates } from "./overview/activity.tsx";
import { ServerHighlightsGrid } from "./overview/highlights.tsx";

export function OverviewView({
  search = "",
}: {
  readonly search?: string | undefined;
}) {
  const query = useApiQuery("/api/v1/overview", ServerOverviewResponseSchema);

  return (
    <div className="stack-lg">
      <PageHeader>
        <div>
          <h1 id="page-heading" tabIndex={-1}>
            Server Overview
          </h1>
          <a className="overview-jump" href="#activity-comparison">
            Compare activity
          </a>
        </div>
        <OverviewDates search={search} />
        {query.state.status === "done" || query.state.status === "degraded" ? (
          <div className="page-meta">
            Last update:{" "}
            {query.state.data.lastIngestAt === null
              ? "awaiting data"
              : formatRelativeTime(
                  query.state.data.lastIngestAt,
                  Date.parse(query.state.data.generatedAt),
                )}
            {query.state.data.lastIngestAt !== null &&
              Date.parse(query.state.data.generatedAt) -
                Date.parse(query.state.data.lastIngestAt) >
                LIVE_STATUS_MAX_AGE_MS &&
              " · delayed"}
          </div>
        ) : null}
      </PageHeader>

      {renderQueryGate(query, "Loading server overview…", (data) => (
        <OverviewContent data={data} search={search} />
      ))}
    </div>
  );
}

function OverviewContent({
  data,
  search,
}: {
  readonly data: ServerOverviewResponse;
  readonly search: string;
}) {
  const { kpis } = data;
  const refNowMs = Date.parse(data.generatedAt);

  return (
    <div className="stack-lg">
      <OnlineRosterPanel
        onlineNow={data.onlineNow}
        maxPlayers={data.maxPlayers}
        players={data.onlinePlayers}
        referenceNowMs={refNowMs}
      />

      {data.liveHealth === null ? null : (
        <LiveStatusStrip health={data.liveHealth} referenceNowMs={refNowMs} />
      )}

      <div className="explore-row">
        <SpaLink href="/server?window=30d">
          Peak online · {formatInt(kpis.peakOnline30d)} in 30 days
        </SpaLink>
        <span className="panel-subtitle">
          {formatInt(kpis.peakOnlineAllTime)} all time
          {kpis.peakOnlineAt === null
            ? ""
            : " · " + formatDateTime(kpis.peakOnlineAt)}
        </span>
      </div>

      <div id="activity-comparison" tabIndex={-1}>
        <OverviewActivity search={search} />
      </div>

      <ServerHighlightsGrid highlights={data.highlights} />

      <details className="session-disclosure overview-trends">
        <summary>30-day activity history</summary>
        <div className="grid-2">
          <div className="panel">
            <div className="panel-header">
              <h2>30-Day Daily Players</h2>
              <span className="panel-subtitle">
                Unique, returning &amp; new
              </span>
            </div>
            <DailyPlayersChart
              points={data.dailyActivity30d}
              caption="Daily unique, returning, and new players over the last 30 days"
            />
          </div>

          <div className="panel">
            <div className="panel-header">
              <h2>30-Day Playtime Hours</h2>
              <span className="panel-subtitle">Active vs total connected</span>
            </div>
            <DailyPlaytimeChart
              points={data.dailyActivity30d}
              caption="Daily connected and active playtime hours over the last 30 days"
            />
          </div>
        </div>
      </details>

      <div className="grid-3">
        <PlayerbaseHealthCard groups={data.playerbaseGroups} />

        <ShareBreakdownPanel
          title="World Playtime Share"
          subtitle="Active hours by world bucket"
          items={data.worldBreakdown.map((item) => ({
            key: item.world,
            label: item.label,
            sharePercent: item.sharePercent,
            detail: `${formatHours(item.activeHours)} active`,
          }))}
        />

        <ShareBreakdownPanel
          title="Game Mode Share"
          subtitle="Active hours & unique players"
          items={data.modeBreakdown.map((item) => ({
            key: item.mode,
            label: item.label,
            sharePercent: item.sharePercent,
            detail: `${formatHours(item.activeHours)} · ${formatCount(item.uniquePlayers, "player")}`,
          }))}
        />
      </div>

      <div className="panel">
        <div className="panel-header">
          <h2>Recent Sessions</h2>
          <span className="panel-subtitle">
            Expand any session for timestamps, AFK split, and combat breakdown
          </span>
        </div>
        <SessionsAccordion sessions={data.recentSessions} />
      </div>
    </div>
  );
}

const LIVE_STATUS_MAX_AGE_MS = 15 * 60 * 1000;

function LiveStatusStrip({
  health,
  referenceNowMs,
}: {
  readonly health: ServerHealthLatest;
  readonly referenceNowMs: number;
}) {
  const capturedMs = Date.parse(health.capturedAt);
  const isFresh =
    !Number.isNaN(capturedMs) &&
    referenceNowMs - capturedMs <= LIVE_STATUS_MAX_AGE_MS;
  const altarBadge = health.windmillThundering
    ? {
        label: "Thunderstorm — Altar Active",
        className: "pill pill-group pill-active",
      }
    : health.windmillRaining
      ? {
          label: "Raining — Altar Active",
          className: "pill pill-group pill-regular",
        }
      : { label: "Clear", className: "pill" };

  return (
    <section
      aria-label={
        isFresh
          ? "Live world and server status"
          : "Last recorded world and server status"
      }
      className="panel live-status-strip"
    >
      <div className="live-status-metrics">
        <span className="live-status-item">
          <Server size={15} aria-hidden="true" />
          <span className="live-status-label">TPS (1m)</span>
          <strong className="mono">{formatDecimal(health.tps1m, 1)}</strong>
        </span>

        <span className="live-status-item">
          <span className="live-status-label">MSPT</span>
          <strong className="mono">
            {formatDecimal(health.msptAvg, 1)} ms
          </strong>
        </span>

        <span className="live-status-item">
          <CloudLightning size={15} aria-hidden="true" />
          <span className="live-status-label">Windmill Altar</span>
          <span className={altarBadge.className}>{altarBadge.label}</span>
        </span>

        <span className="live-status-item">
          <Moon size={15} aria-hidden="true" />
          <span className="live-status-label">Moon</span>
          <strong>{formatMoonPhase(health.moonPhase)}</strong>
        </span>

        <span className="live-status-item">
          <Swords size={15} aria-hidden="true" />
          <span className="live-status-label">Active Matches</span>
          <strong className="mono">
            RWF {formatInt(health.activeRwfMatches)} · Arena{" "}
            {formatInt(health.activeArenaRuns)}
          </strong>
        </span>

        <span className="live-status-item">
          <span className="live-status-label">
            {isFresh ? "Sampled" : "Stale sample"}
          </span>
          <span className="panel-subtitle">
            {formatRelativeTime(health.capturedAt)}
          </span>
        </span>
      </div>

      <SpaLink href="/server" className="btn">
        Server Health
      </SpaLink>
    </section>
  );
}

function OnlineRosterPanel({
  onlineNow,
  maxPlayers,
  players,
  referenceNowMs,
}: {
  readonly onlineNow: number;
  readonly maxPlayers: number;
  readonly players: readonly OnlinePlayerView[];
  readonly referenceNowMs: number;
}) {
  return (
    <div className="panel">
      <div className="panel-header">
        <h2>
          Online Now ({formatInt(onlineNow)} / {formatInt(maxPlayers)})
        </h2>
        <span className="panel-subtitle">
          Live snapshot of connected Storm players
        </span>
      </div>

      {players.length === 0 ? (
        <p className="panel-subtitle">
          No players are currently online on {`ts-mc.net`}.
        </p>
      ) : (
        <div className="online-roster-grid">
          {players.map((player) => {
            const startedMs = Date.parse(player.sessionStartedAt);
            const durationMs = Number.isNaN(startedMs)
              ? 0
              : Math.max(0, referenceNowMs - startedMs);
            return (
              <SpaLink
                key={player.uuid}
                href={playerProfilePathFor(player.name, player.uuid)}
                className="online-player-card"
              >
                <div className="session-summary-primary">
                  <PlayerAvatar seed={player.uuid} skinHash={player.skinHash} />
                  <div>
                    <div>
                      <strong>
                        {displayPlayerName(player.name, player.uuid)}
                      </strong>
                    </div>
                    <div className="panel-subtitle">
                      {formatWorldMode(player.world, player.mode)}
                    </div>
                  </div>
                </div>
                <div style={{ textAlign: "end" }}>
                  <div>
                    {player.afk ? (
                      <span className="pill pill-irregular">AFK</span>
                    ) : (
                      <span className="pill pill-regular">
                        Session {formatDurationMs(durationMs)}
                      </span>
                    )}
                  </div>
                  <div className="panel-subtitle mono">
                    Ping {formatPing(player.pingMs)}
                  </div>
                </div>
              </SpaLink>
            );
          })}
        </div>
      )}
    </div>
  );
}
