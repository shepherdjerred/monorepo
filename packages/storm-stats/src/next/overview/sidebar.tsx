import { useState, type ReactNode } from "react";
import { useRouter } from "@tanstack/react-router";
import { Panel, Tooltip } from "@shepherdjerred/storm-theme/react";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import type { OverviewNowResponse } from "@shepherdjerred/storm-stats/shared/next/overview.ts";
import {
  formatCalendarDayLabel,
  formatDurationMs,
  formatInt,
  formatModeLabel,
  formatPing,
  formatWorldLabel,
} from "@shepherdjerred/storm-stats/web/format.ts";
import { Head, Name, Row } from "./parts.tsx";

const STATUS = {
  smooth: "Running smoothly",
  slow: "A bit slow",
  struggling: "Struggling",
} as const;

export function OnlineNow({
  data,
}: {
  readonly data: OverviewNowResponse;
}): ReactNode {
  const { online, maxPlayers } = data;
  if (online === null) return null;
  return (
    <Panel
      variant="minor"
      title={`Online now · ${String(online.length)} of ${String(maxPlayers)}`}
      flush
    >
      {online.length === 0 ? (
        <p className="overviewPad stormMuted">Nobody is on right now.</p>
      ) : (
        <ul className="overviewList overviewSideList">
          {online.map((player) => (
            <Row
              key={player.uuid}
              lead={<Head player={player} />}
              title={<Name player={player} />}
              detail={`${formatWorldLabel(player.world)}${player.away ? " · away" : ""}`}
              end={
                <Tooltip
                  content={`${formatModeLabel(player.mode)}, ping ${player.pingMs === null ? "unknown" : formatPing(player.pingMs)}`}
                >
                  <button type="button" className="overviewTime">
                    {formatDurationMs(player.minutes * 60_000)}
                  </button>
                </Tooltip>
              }
            />
          ))}
        </ul>
      )}
    </Panel>
  );
}

export function FindPlayer(): ReactNode {
  const router = useRouter();
  const [name, setName] = useState("");
  return (
    <Panel variant="minor" title="Find a player">
      <form
        className="overviewFind"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          const search = name.trim();
          if (search === "") return;
          router.history.push(
            `/players?${new URLSearchParams({ search }).toString()}`,
          );
        }}
      >
        <input
          type="search"
          aria-label="Player name"
          placeholder="Minecraft name"
          maxLength={32}
          autoComplete="off"
          spellCheck={false}
          value={name}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
        <button type="submit" className="statsButton">
          Go
        </button>
      </form>
    </Panel>
  );
}

export function ServerFacts({
  data,
}: {
  readonly data: OverviewNowResponse;
}): ReactNode {
  const { status, peak, players, recordsBegan } = data;
  return (
    <Panel variant="minor" title="Server">
      <dl className="overviewFacts">
        {status === null ? null : (
          <>
            <dt className="stormMuted">Status</dt>
            <dd>{STATUS[status]}</dd>
          </>
        )}
        {peak === null ? null : (
          <>
            <dt className="stormMuted">Most online</dt>
            <dd>
              {formatInt(peak.players)}, {formatCalendarDayLabel(peak.day)}
            </dd>
          </>
        )}
        {players === 0 ? null : (
          <>
            <dt className="stormMuted">
              Players since {formatCalendarDayLabel(recordsBegan)}
            </dt>
            <dd>{formatInt(players)}</dd>
          </>
        )}
      </dl>
      <p>
        <SiteLink href="/server">Server details</SiteLink>
      </p>
    </Panel>
  );
}
