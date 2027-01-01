import type { ReactNode } from "react";
import type { SessionSummary } from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  PLAYER_DIRECTORY_SESSIONS_API_PATH,
  RecentSessionsResponseSchema,
} from "@shepherdjerred/storm-stats/shared/next/players-directory.ts";
import { DataPanel } from "@shepherdjerred/storm-stats/next/ui/data-panel.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  formatCount,
  formatDateTime,
  formatDurationMs,
  formatPlatform,
  formatRelativeTime,
  formatWorldMode,
} from "@shepherdjerred/storm-stats/web/format.ts";
import { PlayerAvatar } from "@shepherdjerred/storm-stats/web/player-head.tsx";

function ending(session: SessionSummary): string {
  if (session.ongoing) return "In progress";
  return session.endedAt === null
    ? "Not recorded"
    : formatDateTime(session.endedAt);
}

function when(session: SessionSummary, nowIso: string): string {
  if (session.ongoing) return "Online";
  return session.endedAt === null
    ? "End not recorded"
    : formatRelativeTime(session.endedAt, Date.parse(nowIso));
}

function Session({
  session,
  nowIso,
  named,
}: {
  readonly session: SessionSummary;
  readonly nowIso: string;
  /** Whether to say whose visit it is: not on their own page. */
  readonly named: boolean;
}): ReactNode {
  const away = Math.max(0, session.connectedMs - session.activeMs);
  const facts: readonly (readonly [string, string])[] = [
    ["Started", formatDateTime(session.startedAt)],
    ["Ended", ending(session)],
    [
      "Time",
      `${formatDurationMs(session.activeMs)} playing, ${formatDurationMs(away)} away`,
    ],
    ["World", formatWorldMode(session.primaryWorld, session.primaryMode)],
    ["Plays on", formatPlatform(session.platform)],
    [
      "Fighting",
      [
        formatCount(session.pvpKills, "player kill"),
        formatCount(session.mobKills, "mob kill"),
        formatCount(session.deaths, "death"),
      ].join(", "),
    ],
  ];
  return (
    <details>
      <summary>
        {named ? (
          <>
            <PlayerAvatar
              seed={session.playerUuid}
              skinHash={session.skinHash}
            />
            <b>{session.playerName}</b>
          </>
        ) : (
          <b>{formatDateTime(session.startedAt)}</b>
        )}
        <span className="stormMuted">{when(session, nowIso)}</span>
        <span>{formatDurationMs(session.connectedMs)}</span>
      </summary>
      <dl>
        {facts.map(([term, value]) => (
          <div key={term}>
            <dt>{term}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {named ? (
        <SiteLink href={`/player/${session.playerUuid}`}>
          {session.playerName}’s page
        </SiteLink>
      ) : null}
    </details>
  );
}

/** Visits, each opening to its details. */
export function SessionList({
  sessions,
  nowIso,
  named = true,
}: {
  readonly sessions: readonly SessionSummary[];
  readonly nowIso: string;
  readonly named?: boolean;
}): ReactNode {
  return (
    <ul className="playersList playersSessions">
      {sessions.map((session) => (
        <li key={session.sessionId}>
          <Session session={session} nowIso={nowIso} named={named} />
        </li>
      ))}
    </ul>
  );
}

/** The newest visits. Its own read, so the list above never waits for it. */
export function RecentSessions(): ReactNode {
  const query = useApiQuery(
    PLAYER_DIRECTORY_SESSIONS_API_PATH,
    RecentSessionsResponseSchema,
  );
  return (
    <QueryRegion query={query} label="Loading recent sessions">
      {({ sessions, generatedAt }) => (
        <DataPanel
          flush
          variant="minor"
          title="Recent sessions"
          hasData={sessions.length > 0}
        >
          <SessionList sessions={sessions} nowIso={generatedAt} />
        </DataPanel>
      )}
    </QueryRegion>
  );
}
