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
}: {
  readonly session: SessionSummary;
  readonly nowIso: string;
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
        <PlayerAvatar seed={session.playerUuid} skinHash={session.skinHash} />
        <b>{session.playerName}</b>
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
      <SiteLink href={`/player/${session.playerUuid}`}>
        {session.playerName}’s page
      </SiteLink>
    </details>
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
          <ul className="playersList playersSessions">
            {sessions.map((session) => (
              <li key={session.sessionId}>
                <Session session={session} nowIso={generatedAt} />
              </li>
            ))}
          </ul>
        </DataPanel>
      )}
    </QueryRegion>
  );
}
