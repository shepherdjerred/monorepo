import {
  Activity,
  Award,
  Clock,
  CloudLightning,
  Flame,
  Gem,
  Moon,
  Server,
  Store,
  Swords,
  Users,
  Zap,
} from "lucide-react";
import {
  ServerOverviewResponseSchema,
  type OnlinePlayerView,
  type ServerHealthLatest,
  type ServerOverviewHighlights,
  type ServerOverviewResponse,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import { useApiQuery } from "@shepherdjerred/storm-stats/client/api.ts";
import {
  formatActiveRatio,
  formatCompact,
  formatCount,
  formatDateTime,
  formatDecimal,
  formatDurationMs,
  formatHours,
  formatInt,
  formatMinutes,
  formatMoonPhase,
  formatPercent,
  formatPing,
  formatRelativeTime,
  formatWorldMode,
} from "@shepherdjerred/storm-stats/client/format.ts";
import { playerProfilePathFor } from "@shepherdjerred/storm-stats/client/router.ts";
import { displayPlayerName } from "@shepherdjerred/storm-stats/shared/player-name.ts";
import {
  PlayerAvatar,
  renderQueryGate,
} from "@shepherdjerred/storm-stats/client/components/brand.tsx";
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

export function OverviewView() {
  const query = useApiQuery("/api/v1/overview", ServerOverviewResponseSchema);

  return (
    <div className="stack-lg">
      <PageHeader>
        <div>
          <h1 id="page-heading" tabIndex={-1}>
            Server Overview
          </h1>
          <p className="page-subtitle">
            Live player telemetry, 30-day activity velocity, world share, and
            recent sessions on The Storm.
          </p>
        </div>
        {query.state.status === "done" || query.state.status === "degraded" ? (
          <div className="page-meta">
            Last ingest:{" "}
            {query.state.data.lastIngestAt === null
              ? "awaiting batch"
              : formatRelativeTime(query.state.data.lastIngestAt)}
          </div>
        ) : null}
      </PageHeader>

      {renderQueryGate(query, "Loading server overview…", (data) => (
        <OverviewContent data={data} />
      ))}
    </div>
  );
}

function OverviewContent({ data }: { readonly data: ServerOverviewResponse }) {
  const { kpis } = data;
  const activeRatio30d = formatActiveRatio(
    kpis.activeHours30d * 3_600_000,
    kpis.connectedHours30d * 3_600_000,
  );
  const generatedMs = Date.parse(data.generatedAt);
  const refNowMs = Number.isNaN(generatedMs) ? Date.now() : generatedMs;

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

      <section aria-label="Key server metrics" className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">
            <span>Unique Players (30d)</span>
            <Users size={16} aria-hidden="true" />
          </div>
          <div className="kpi-value">{formatInt(kpis.uniquePlayers30d)}</div>
          <div className="kpi-detail">
            24h: <strong>{formatInt(kpis.uniquePlayers24h)}</strong> · 7d:{" "}
            <strong>{formatInt(kpis.uniquePlayers7d)}</strong> · All-time:{" "}
            <strong>{formatInt(kpis.totalPlayers)}</strong>
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">
            <span>New Players (30d)</span>
            <Zap size={16} aria-hidden="true" />
          </div>
          <div className="kpi-value">{formatInt(kpis.newPlayers30d)}</div>
          <div className="kpi-detail">
            24h: <strong>{formatInt(kpis.newPlayers24h)}</strong> · 7d:{" "}
            <strong>{formatInt(kpis.newPlayers7d)}</strong> joined The Storm
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">
            <span>Active vs Connected (30d)</span>
            <Activity size={16} aria-hidden="true" />
          </div>
          <div className="kpi-value">
            {formatHours(kpis.activeHours30d)} /{" "}
            {formatHours(kpis.connectedHours30d)}
          </div>
          <div className="kpi-detail">
            {formatPercent(activeRatio30d, 0)} active · All-time:{" "}
            <strong>{formatHours(kpis.totalActiveHours)}</strong>
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">
            <span>Mean Session (30d)</span>
            <Clock size={16} aria-hidden="true" />
          </div>
          <div className="kpi-value">
            {formatMinutes(kpis.meanSessionMinutes30d)}
          </div>
          <div className="kpi-detail">
            Mean active:{" "}
            <strong>{formatMinutes(kpis.meanActiveMinutes30d)}</strong> ·{" "}
            {formatCount(kpis.completedSessions30d, "session")}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">
            <span>Peak Concurrent Online</span>
            <Flame size={16} aria-hidden="true" />
          </div>
          <div className="kpi-value">
            {formatInt(kpis.peakOnline30d)} /{" "}
            {formatInt(kpis.peakOnlineAllTime)}
          </div>
          <div className="kpi-detail">
            30d / All-Time
            {kpis.peakOnlineAt === null
              ? ""
              : ` · Record ${formatDateTime(kpis.peakOnlineAt)}`}
          </div>
        </div>
      </section>

      <ServerHighlightsGrid highlights={data.highlights} />

      <div className="grid-2">
        <div className="panel">
          <div className="panel-header">
            <h2>30-Day Daily Players</h2>
            <span className="panel-subtitle">Unique, returning &amp; new</span>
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

function ServerHighlightsGrid({
  highlights,
}: {
  readonly highlights: ServerOverviewHighlights;
}) {
  return (
    <section aria-label="Server highlights" className="kpi-grid">
      <SpaLink href="/economy" className="kpi-card kpi-card-link">
        <div className="kpi-label">
          <span>Crystals in Circulation</span>
          <Gem size={16} aria-hidden="true" />
        </div>
        <div className="kpi-value">
          {formatCompact(highlights.totalCrystalsInCirculation)}
        </div>
        <div className="kpi-detail">
          {formatInt(highlights.totalCrystalsInCirculation)} total · Economy
          &amp; Towns
        </div>
      </SpaLink>

      <SpaLink href="/economy?tab=market" className="kpi-card kpi-card-link">
        <div className="kpi-label">
          <span>Active Chest Shops</span>
          <Store size={16} aria-hidden="true" />
        </div>
        <div className="kpi-value">
          {formatInt(highlights.activeChestShops)}
        </div>
        <div className="kpi-detail">Live storefronts · Browse Market</div>
      </SpaLink>

      <SpaLink href="/minigames" className="kpi-card kpi-card-link">
        <div className="kpi-label">
          <span>Search &amp; Destroy Matches</span>
          <Swords size={16} aria-hidden="true" />
        </div>
        <div className="kpi-value">{formatInt(highlights.totalRwfMatches)}</div>
        <div className="kpi-detail">Recorded matches · Minigames</div>
      </SpaLink>

      <SpaLink href="/progression" className="kpi-card kpi-card-link">
        <div className="kpi-label">
          <span>Advancements Unlocked</span>
          <Award size={16} aria-hidden="true" />
        </div>
        <div className="kpi-value">
          {formatInt(highlights.totalAdvancementsUnlocked)}
        </div>
        <div className="kpi-detail">
          <strong>{formatInt(highlights.totalStormShardsUpgraded)}</strong>{" "}
          Storm Shards forged · Progression
        </div>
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
