import { useState } from "react";
import { ChevronDown } from "lucide-react";
import {
  RwfMatchDetailResponseSchema,
  type MinigamesOverviewResponse,
  type RwfMatchDetailResponse,
} from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import type { RwfBotSnapshot } from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import { displayPlayerName } from "@shepherdjerred/storm-stats/shared/player-name.ts";
import { useApiQuery } from "@shepherdjerred/storm-stats/client/api.ts";
import {
  formatCount,
  formatDateTime,
  formatDecimal,
  formatDurationMs,
  formatInt,
  formatPercent,
  formatRelativeTime,
  formatTitleIdentifier,
} from "@shepherdjerred/storm-stats/client/format.ts";
import type { ColumnAccessor } from "@shepherdjerred/storm-stats/client/sort.ts";
import {
  PlayerIdentityLink,
  renderQueryGate,
} from "@shepherdjerred/storm-stats/client/components/brand.tsx";
import {
  ResponsiveTable,
  SortableTh,
  useClientTableSort,
} from "@shepherdjerred/storm-stats/client/components/sortable-table.tsx";
import { computeWinRate } from "./domain-shared.tsx";

type RwfRecentMatchRow = MinigamesOverviewResponse["rwfRecentMatches"][number];

const RWF_BOT_ACCESSORS: Readonly<
  Record<
    | "displayName"
    | "mu"
    | "sigma"
    | "matches"
    | "wins"
    | "winRate"
    | "kills"
    | "plants"
    | "defuses",
    ColumnAccessor<RwfBotSnapshot>
  >
> = {
  displayName: { kind: "text", getValue: (row) => row.displayName },
  mu: { kind: "number", getValue: (row) => row.mu },
  sigma: { kind: "number", getValue: (row) => row.sigma },
  matches: { kind: "number", getValue: (row) => row.matches },
  wins: { kind: "number", getValue: (row) => row.wins },
  winRate: {
    kind: "number",
    getValue: (row) => computeWinRate(row.wins, row.matches),
  },
  kills: { kind: "number", getValue: (row) => row.kills },
  plants: { kind: "number", getValue: (row) => row.plants },
  defuses: { kind: "number", getValue: (row) => row.defuses },
};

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

function MatchScoreboardTable({
  detail,
}: {
  readonly detail: RwfMatchDetailResponse;
}) {
  return (
    <div className="match-scoreboard-body">
      <div className="match-scoreboard-meta">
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
  matches,
}: {
  readonly matches: readonly RwfRecentMatchRow[];
}) {
  return (
    <div className="panel">
      <div className="panel-header">
        <h2>Recent Matches</h2>
        <span className="panel-subtitle">
          Expand any match to load its full per-player scoreboard (multiple
          matches can be opened side by side)
        </span>
      </div>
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

export function RwfBotsTabPanel({
  bots,
}: {
  readonly bots: readonly RwfBotSnapshot[];
}) {
  const botSort = useClientTableSort({
    rows: bots,
    initial: { column: "mu", direction: "descending" },
    accessors: RWF_BOT_ACCESSORS,
    labels: {
      displayName: "Bot",
      mu: "TrueSkill μ",
      sigma: "σ",
      matches: "Matches",
      wins: "Wins",
      winRate: "Win%",
      kills: "K / D",
      plants: "Plants",
      defuses: "Defuses",
    },
  });

  return (
    <div className="panel">
      <div className="panel-header">
        <h2>Top RWF Bot Personalities</h2>
        <span className="panel-subtitle">
          TrueSkill ratings, combat stats &amp; bomb objectives for{" "}
          {formatCount(bots.length, "bot")}
        </span>
      </div>
      {botSort.sortedRows.length === 0 ? (
        <p className="panel-subtitle">No RWF bot telemetry recorded yet.</p>
      ) : (
        <ResponsiveTable caption="RWF bot personalities TrueSkill leaderboard">
          <thead>
            <tr>
              <SortableTh label="Bot" {...botSort.headerProps("displayName")} />
              <SortableTh
                label="TrueSkill μ"
                numeric
                {...botSort.headerProps("mu")}
              />
              <SortableTh label="σ" numeric {...botSort.headerProps("sigma")} />
              <SortableTh
                label="Matches"
                numeric
                {...botSort.headerProps("matches")}
              />
              <SortableTh
                label="Wins"
                numeric
                {...botSort.headerProps("wins")}
              />
              <SortableTh
                label="Win%"
                numeric
                {...botSort.headerProps("winRate")}
              />
              <SortableTh
                label="K / D"
                numeric
                {...botSort.headerProps("kills")}
              />
              <SortableTh
                label="Plants"
                numeric
                {...botSort.headerProps("plants")}
              />
              <SortableTh
                label="Defuses"
                numeric
                {...botSort.headerProps("defuses")}
              />
            </tr>
          </thead>
          <tbody>
            {botSort.sortedRows.map((row) => (
              <tr key={row.personalityId}>
                <th scope="row">{row.displayName}</th>
                <td data-label="TrueSkill μ" className="num-col">
                  <strong>{formatDecimal(row.mu, 2)}</strong>
                </td>
                <td data-label="σ" className="num-col">
                  {formatDecimal(row.sigma, 2)}
                </td>
                <td data-label="Matches" className="num-col">
                  {formatInt(row.matches)}
                </td>
                <td data-label="Wins" className="num-col">
                  {formatInt(row.wins)}
                </td>
                <td data-label="Win%" className="num-col">
                  {formatPercent(computeWinRate(row.wins, row.matches), 1)}
                </td>
                <td data-label="K / D" className="num-col mono">
                  {formatInt(row.kills)} / {formatInt(row.deaths)}
                </td>
                <td data-label="Plants" className="num-col">
                  {formatInt(row.plants)}
                </td>
                <td data-label="Defuses" className="num-col">
                  {formatInt(row.defuses)}
                </td>
              </tr>
            ))}
          </tbody>
        </ResponsiveTable>
      )}
    </div>
  );
}
