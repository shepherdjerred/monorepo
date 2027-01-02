import { useState, type ReactNode } from "react";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import {
  DuelMomentsSchema,
  type DuelBoard,
  type DuelMoments,
  type DuelTotals,
} from "@shepherdjerred/storm-stats/shared/ingest/duels.ts";
import { useApiQuery } from "./api.ts";
import {
  formatDateTime,
  formatDurationMs,
  formatTitleIdentifier as title,
  formatInt,
  formatDecimal,
  formatKdr,
  formatPercent,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";

type Match = DuelBoard["history"][number];
type Stats = DuelTotals["stats"];
export const DUEL_API = "/api/v1/minigames/duels";

export function DuelData<T>({
  query,
  children,
}: {
  readonly query: { state: Loaded<T>; refetch: () => void };
  readonly children: (data: T) => ReactNode;
}) {
  return (
    <LoadingBlock
      values={{ data: query.state }}
      fallback={
        <p className="duelCard" role="status">
          Loading duels…
        </p>
      }
      renderError={(errors) => (
        <p className="duelCard" role="alert">
          {Loaded.messageOf(errors[0].error)}{" "}
          <button type="button" onClick={query.refetch}>
            Try again
          </button>
        </p>
      )}
    >
      {({ data }, meta) => (
        <>
          {meta.errors.length > 0 ? (
            <p className="duelCard" role="status">
              Showing saved results.{" "}
              <button type="button" onClick={query.refetch}>
                Refresh
              </button>
            </p>
          ) : null}
          {children(data)}
        </>
      )}
    </LoadingBlock>
  );
}

export function Values({ stats }: { readonly stats: Stats }) {
  return (
    <dl className="duelValues">
      {Object.entries(stats)
        .toSorted(([a], [b]) => a.localeCompare(b))
        .map(([key, n]) => (
          <div key={key}>
            <dt>
              {key === "aliveMs"
                ? "Time alive"
                : title(key.replaceAll(/([A-Z])/gu, " $1"))}
            </dt>
            <dd>
              {key === "aliveMs"
                ? formatDurationMs(n)
                : Number.isInteger(n)
                  ? formatInt(n)
                  : formatDecimal(n)}
            </dd>
          </div>
        ))}
    </dl>
  );
}

export function Scores({
  players,
  career,
}: {
  readonly players: readonly (
    | { uuid: string; name: string; stats: Stats; team?: string }
    | DuelBoard["players"][number]
  )[];
  readonly career: boolean;
}) {
  const label = career ? "Duel leaderboard" : "Match scoreboard";
  return (
    <div className="duelTable" role="region" aria-label={label} tabIndex={0}>
      <table aria-label={label}>
        <thead>
          <tr>
            {[
              "Fighter",
              ...(career ? ["Played", "Won", "Win rate"] : ["Team"]),
              "Kills",
              "Deaths",
              "Assists",
              "K/D",
              "Damage",
              "Healing",
              "Accuracy",
            ].map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {players.map((p) => {
            const s = p.stats;
            const kills = s["kills"] ?? 0;
            const deaths = s["deaths"] ?? 0;
            const arrows = s["arrowsFired"] ?? 0;
            return (
              <tr key={p.uuid}>
                <th scope="row">{p.name}</th>
                {"matches" in p ? (
                  <>
                    <td>{formatInt(p.matches)}</td>
                    <td>{formatInt(p.wins)}</td>
                    <td>{formatPercent((100 * p.wins) / p.matches)}</td>
                  </>
                ) : (
                  <td>{title(p.team ?? "")}</td>
                )}
                <td>{formatInt(kills)}</td>
                <td>{formatInt(deaths)}</td>
                <td>{formatInt(s["assists"] ?? 0)}</td>
                <td>{formatKdr(kills, deaths)}</td>
                <td>{formatDecimal(s["damageDealt"] ?? 0)}</td>
                <td>{formatDecimal(s["healing"] ?? 0)}</td>
                <td>
                  {arrows > 0
                    ? formatPercent((100 * (s["arrowsHit"] ?? 0)) / arrows)
                    : "—"}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Moments({
  match,
  events,
}: {
  readonly match: Match;
  readonly events: DuelMoments;
}) {
  const [round, choose] = useState("");
  const [limit, more] = useState(20);
  const lines = events
    .map((event, sequence) => ({ ...event, sequence }))
    .filter((e) => round === "" || String(e.round) === round);
  const who = (id: string | undefined) =>
    match.players.find((p) => p.uuid === id)?.name;
  return (
    <>
      <label>
        Round{" "}
        <select
          value={round}
          onChange={(e) => {
            choose(e.target.value);
            more(20);
          }}
        >
          <option value="">All rounds</option>
          {match.rounds.map((r) => (
            <option key={r.round} value={r.round}>
              {formatInt(r.round)}
            </option>
          ))}
        </select>
      </label>
      {events.length === 4000 ? (
        <p>Showing the first 4,000 events. Totals cover the whole match.</p>
      ) : null}
      <ol className="duelTimeline">
        {lines.slice(0, limit).map((e) => (
          <li key={e.sequence}>
            <time>{formatDurationMs(e.ms)}</time>{" "}
            <strong>{who(e.actor)}</strong> {title(e.kind)}
            {e.target === undefined || e.target === e.actor ? null : (
              <> → {who(e.target)}</>
            )}{" "}
            {e.item === undefined ? "" : title(e.item)}{" "}
            {e.value === undefined || e.value === 0
              ? ""
              : formatDecimal(e.value)}
          </li>
        ))}
      </ol>
      {lines.length > limit ? (
        <button
          type="button"
          onClick={() => {
            more(limit + 40);
          }}
        >
          More events
        </button>
      ) : null}
    </>
  );
}

function Scorecard({ match }: { readonly match: Match }) {
  const query = useApiQuery(
    DUEL_API + "/" + match.id + "/events",
    DuelMomentsSchema,
  );
  return (
    <div className="duelStack">
      <p>
        {match.format} · {title(match.kit)} · {title(match.reason)} ·{" "}
        {formatDurationMs(match.durationMs)} · {formatInt(match.spectators)}{" "}
        spectators ({formatInt(match.peakSpectators)} peak)
      </p>
      <Scores players={match.players} career={false} />
      <details>
        <summary>Rules and host</summary>
        <dl className="duelValues">
          <div>
            <dt>Host</dt>
            <dd>{match.players.find((p) => p.uuid === match.host)?.name}</dd>
          </div>
          {Object.entries(match.rules).map(([key, value]) => (
            <div key={key}>
              <dt>
                {key === "friendlyfire"
                  ? "Friendly fire"
                  : title(key.replaceAll(/([A-Z])/gu, " $1"))}
              </dt>
              <dd>
                {value === "true" ? "On" : value === "false" ? "Off" : value}
              </dd>
            </div>
          ))}
        </dl>
      </details>
      <div className="duelGrid">
        {match.rounds.map((r) => (
          <div key={r.round}>
            Round {formatInt(r.round)} <strong>{title(r.winner)}</strong> ·{" "}
            {formatDurationMs(r.durationMs)}
          </div>
        ))}
      </div>
      {match.players.map((p) => (
        <details key={p.uuid}>
          <summary>{p.name} · Combat and equipment</summary>
          <Values stats={p.stats} />
        </details>
      ))}
      <DuelData query={query}>
        {(events) =>
          events === null ? (
            <p>Match unavailable</p>
          ) : (
            <Moments match={match} events={events} />
          )
        }
      </DuelData>
    </div>
  );
}

export function MatchRow({ match }: { readonly match: Match }) {
  const [open, show] = useState(false);
  const team = (color: string) =>
    match.players
      .filter((p) => p.team === color)
      .map((p) => p.name)
      .join(" + ");
  return (
    <details
      onToggle={(event) => {
        show(event.currentTarget.open);
      }}
    >
      <summary>
        {formatDateTime(new Date(match.startedAt).toISOString())} ·{" "}
        {title(match.court)}
        <strong>
          {" "}
          {team("red")} {formatInt(match.red)}–{formatInt(match.blue)}{" "}
          {team("blue")}
        </strong>
        {" · "}
        {match.winner === "draw" ? "Draw" : title(match.winner) + " won"}
      </summary>
      {open ? <Scorecard match={match} /> : null}
    </details>
  );
}
