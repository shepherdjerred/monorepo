import { useState } from "react";
import { ChevronDown } from "lucide-react";
import {
  RwfMatchDetailResponseSchema,
  type MinigamesOverviewResponse,
  type RwfMatchDetailResponse,
} from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import { displayPlayerName } from "@shepherdjerred/storm-stats/shared/player-name.ts";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  formatCount,
  formatDateTime,
  formatDurationMs,
  formatInt,
  formatPercent,
  formatRelativeTime,
  formatTitleIdentifier,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import {
  PlayerIdentityLink,
  renderQueryGate,
} from "@shepherdjerred/storm-stats/client/components/brand.tsx";
import { ResponsiveTable } from "@shepherdjerred/storm-stats/client/components/sortable-table.tsx";
import { MatchLink, MatchPages } from "./minigames-leaderboard.tsx";

type RwfRecentMatchRow = MinigamesOverviewResponse["rwfRecentMatches"][number];

function winnerPillClass(team: string | null): string {
  if (team === null) {
    return "pill";
  }
  const lower = team.toLowerCase();
  if (lower.includes("red")) {
    return "pill pill-danger";
  }
  return lower.includes("blue")
    ? "pill pill-group pill-active"
    : "pill pill-group pill-regular";
}

export function MatchScoreboardTable({
  detail,
}: {
  readonly detail: RwfMatchDetailResponse;
}) {
  return (
    <div className="match-scoreboard-body">
      <div className="match-scoreboard-meta">
        <MatchLink match={detail.matchId} />
        <span>
          Started: <strong>{formatDateTime(detail.startedAt)}</strong>
        </span>
        <span>
          Duration: <strong>{formatDurationMs(detail.durationMs)}</strong>
        </span>
        <span>
          End reason: <strong>{formatTitleIdentifier(detail.endReason)}</strong>
        </span>
        <span>
          Roster: <strong>{formatCount(detail.humansCount, "human")}</strong> ·{" "}
          <strong>{formatCount(detail.botsCount, "bot")}</strong>
        </span>
      </div>

      {detail.players.length === 0 ? (
        <p className="panel-subtitle">No player scoreboard rows recorded.</p>
      ) : (
        <ResponsiveTable
          caption={`Scoreboard for ${formatTitleIdentifier(detail.mapId)} match ${detail.matchId}`}
        >
          <thead>
            <tr>
              <th scope="col">Participant</th>
              <th scope="col">Team</th>
              <th scope="col">Kit</th>
              <th scope="col">Outcome</th>
              <th scope="col" className="num-col">
                K / D / A
              </th>
              <th scope="col" className="num-col">
                Damage
              </th>
              <th scope="col" className="num-col">
                Arms / Defuses
              </th>
              <th scope="col" className="num-col">
                Accuracy
              </th>
              <th scope="col" className="num-col">
                Alive
              </th>
              <th scope="col" className="num-col">
                Credits
              </th>
            </tr>
          </thead>
          <tbody>
            {detail.players.map((player) => {
              const acc =
                player.shotsFired <= 0
                  ? 0
                  : (player.shotsHit / player.shotsFired) * 100;
              return (
                <tr key={`${player.team}-${player.name}`}>
                  <th scope="row">
                    {player.uuid === null ? (
                      <span>
                        {player.name} <span className="pill">Bot</span>
                      </span>
                    ) : (
                      <PlayerIdentityLink
                        uuid={player.uuid}
                        name={player.name}
                        skinHash={player.skinHash}
                      />
                    )}
                  </th>
                  <td data-label="Team">
                    <span className={winnerPillClass(player.team)}>
                      {formatTitleIdentifier(player.team)}
                    </span>
                  </td>
                  <td data-label="Kit">
                    {player.kit === null
                      ? "—"
                      : formatTitleIdentifier(player.kit)}
                  </td>
                  <td data-label="Outcome">
                    {formatTitleIdentifier(player.outcome)}
                  </td>
                  <td data-label="K / D / A" className="num-col mono">
                    <strong>{formatInt(player.kills)}</strong> /{" "}
                    {formatInt(player.deaths)} / {formatInt(player.assists)}
                  </td>
                  <td data-label="Damage" className="num-col">
                    {formatInt(player.damageDealt)}
                  </td>
                  <td data-label="Arms / Defuses" className="num-col mono">
                    {formatInt(player.arms)} / {formatInt(player.defuses)}
                  </td>
                  <td data-label="Accuracy" className="num-col">
                    {formatPercent(acc, 1)}
                  </td>
                  <td data-label="Alive" className="num-col">
                    {formatDurationMs(player.timeAliveMs)}
                  </td>
                  <td data-label="Credits" className="num-col">
                    {formatInt(player.creditsPaid)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </ResponsiveTable>
      )}
    </div>
  );
}

function RwfMatchAccordionItem({
  match,
}: {
  readonly match: RwfRecentMatchRow;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const url = isOpen
    ? `/api/v1/minigames/rwf/matches/${encodeURIComponent(match.matchId)}`
    : null;
  const query = useApiQuery(url, RwfMatchDetailResponseSchema);

  return (
    <details
      className="session-disclosure match-scoreboard-details"
      onToggle={(event) => {
        setIsOpen(event.currentTarget.open);
      }}
    >
      <summary>
        <div className="session-summary-primary">
          <strong>{formatTitleIdentifier(match.mapId)}</strong>
          <span className={winnerPillClass(match.winnerTeam)}>
            {match.winnerTeam === null
              ? "Draw"
              : `${formatTitleIdentifier(match.winnerTeam)} Win`}
          </span>
          <span className="pill">{formatTitleIdentifier(match.endReason)}</span>
          <span
            className="panel-subtitle"
            title={formatDateTime(match.endedAt)}
          >
            {formatRelativeTime(match.endedAt)}
          </span>
        </div>
        <div className="session-summary-metrics">
          <span>
            <strong>{formatDurationMs(match.durationMs)}</strong>
          </span>
          <span>
            {formatCount(match.humansCount, "player")} ·{" "}
            {formatCount(match.botsCount, "bot")}
          </span>
          {match.mvpName === null ? null : (
            <span>
              MVP: <strong>{displayPlayerName(match.mvpName)}</strong> (
              {formatInt(match.mvpKills)}
              K)
            </span>
          )}
          <ChevronDown
            size={16}
            className="session-chevron"
            aria-hidden="true"
          />
        </div>
      </summary>
      {isOpen
        ? renderQueryGate(query, "Loading match scoreboard…", (detail) => (
            <MatchScoreboardTable detail={detail} />
          ))
        : null}
    </details>
  );
}

export function RwfRecentMatchesPanel({
  data,
}: {
  readonly data: MinigamesOverviewResponse;
}) {
  const matches = data.rwfRecentMatches;
  const total = data.boards?.matches ?? matches.length;
  return (
    <div className="panel">
      <div className="panel-header">
        <h2>Recent Matches</h2>
        <span className="panel-subtitle">
          Expand any match to load its full per-player scoreboard (multiple
          matches can be opened side by side)
        </span>
      </div>
      <MatchPages total={total} />
      {matches.length === 0 ? (
        <p className="panel-subtitle">
          No recent Search &amp; Destroy matches.
        </p>
      ) : (
        <div className="sessions-list">
          {matches.map((match) => (
            <RwfMatchAccordionItem key={match.matchId} match={match} />
          ))}
        </div>
      )}
    </div>
  );
}
