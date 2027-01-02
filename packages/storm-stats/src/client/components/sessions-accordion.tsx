import { ChevronDown } from "lucide-react";
import type { SessionSummary } from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  formatActiveRatio,
  formatCount,
  formatDateTime,
  formatDurationMs,
  formatPercent,
  formatRelativeTime,
  formatWorldMode,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { playerProfilePathFor } from "@shepherdjerred/storm-stats/client/router.ts";
import { displayPlayerName } from "@shepherdjerred/storm-stats/shared/player-name.ts";
import { PlatformBadge } from "./brand.tsx";
import { PlayerAvatar } from "@shepherdjerred/storm-stats/web/player-head.tsx";
import { SpaLink } from "./spa-link.tsx";

export function SessionsAccordion({
  sessions,
  showPlayerIdentity = true,
  emptyMessage = "No sessions recorded yet.",
}: {
  readonly sessions: readonly SessionSummary[];
  readonly showPlayerIdentity?: boolean;
  readonly emptyMessage?: string;
}) {
  if (sessions.length === 0) {
    return <p className="panel-subtitle">{emptyMessage}</p>;
  }

  return (
    <div className="sessions-list">
      {sessions.map((session) => {
        const activePct = formatActiveRatio(
          session.activeMs,
          session.connectedMs,
        );
        const afkMs = Math.max(0, session.connectedMs - session.activeMs);
        return (
          <details key={session.sessionId} className="session-disclosure">
            <summary>
              <div className="session-summary-primary">
                {showPlayerIdentity ? (
                  <>
                    <PlayerAvatar
                      seed={session.playerUuid}
                      skinHash={session.skinHash}
                    />
                    <strong>
                      {displayPlayerName(
                        session.playerName,
                        session.playerUuid,
                      )}
                    </strong>
                  </>
                ) : (
                  <strong>{formatDateTime(session.startedAt)}</strong>
                )}
                {session.ongoing ? (
                  <span className="pill pill-regular">Live Session</span>
                ) : session.endedAt === null ? (
                  <span className="panel-subtitle">End unavailable</span>
                ) : (
                  <span className="panel-subtitle">
                    {formatRelativeTime(session.endedAt)}
                  </span>
                )}
                <PlatformBadge platform={session.platform} />
              </div>
              <div className="session-summary-metrics">
                <span>
                  <strong>{formatDurationMs(session.connectedMs)}</strong> total
                </span>
                <span className="pill pill-active">
                  {formatPercent(activePct, 0)} active
                </span>
                <span>
                  {formatWorldMode(session.primaryWorld, session.primaryMode)}
                </span>
                <span>
                  {formatCount(session.pvpKills, "PvP kill")} ·{" "}
                  {formatCount(session.mobKills, "mob kill")} ·{" "}
                  {formatCount(session.deaths, "death")}
                </span>
                <ChevronDown
                  size={16}
                  className="session-chevron"
                  aria-hidden="true"
                />
              </div>
            </summary>
            <div className="session-details-body">
              <div>
                <div className="session-kv-label">Session Window</div>
                <div className="session-kv-val">
                  {formatDateTime(session.startedAt)} →{" "}
                  {session.ongoing
                    ? "In progress"
                    : session.endedAt === null
                      ? "No end recorded"
                      : formatDateTime(session.endedAt)}
                </div>
              </div>
              <div>
                <div className="session-kv-label">Active vs AFK Time</div>
                <div className="session-kv-val">
                  {formatDurationMs(session.activeMs)} active ·{" "}
                  {formatDurationMs(afkMs)} AFK ({formatPercent(activePct, 1)})
                </div>
              </div>
              <div>
                <div className="session-kv-label">World &amp; Mode</div>
                <div className="session-kv-val">
                  {formatWorldMode(session.primaryWorld, session.primaryMode)}
                </div>
              </div>
              <div>
                <div className="session-kv-label">Combat Summary</div>
                <div className="session-kv-val">
                  {formatCount(session.pvpKills, "player kill")} ·{" "}
                  {formatCount(session.mobKills, "mob kill")} ·{" "}
                  {formatCount(session.deaths, "death")}
                </div>
              </div>
              {showPlayerIdentity ? (
                <div>
                  <div className="session-kv-label">Player Profile</div>
                  <div className="session-kv-val">
                    <SpaLink
                      href={playerProfilePathFor(
                        session.playerName,
                        session.playerUuid,
                      )}
                    >
                      Inspect{" "}
                      {displayPlayerName(
                        session.playerName,
                        session.playerUuid,
                      )}{" "}
                      →
                    </SpaLink>
                  </div>
                </div>
              ) : null}
            </div>
          </details>
        );
      })}
    </div>
  );
}
