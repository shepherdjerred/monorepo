import type { ReactNode } from "react";
import { Panel, StatTiles } from "@shepherdjerred/storm-theme/react";
import {
  PLAYER_DIRECTORY_SUMMARY_API_PATH,
  PlayerDirectorySummarySchema,
  type PlayerDirectorySummary,
} from "@shepherdjerred/storm-stats/shared/next/players-directory.ts";
import { PlayerLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  formatDurationMs,
  formatInt,
  formatWorldLabel,
} from "@shepherdjerred/storm-stats/web/format.ts";
import { formatShortDay } from "./format.ts";

export function useDirectorySummary() {
  return useApiQuery(
    PLAYER_DIRECTORY_SUMMARY_API_PATH,
    PlayerDirectorySummarySchema,
  );
}

export function SummaryTiles({
  data,
}: {
  readonly data: PlayerDirectorySummary;
}): ReactNode {
  return (
    <Panel>
      <StatTiles
        items={[
          {
            key: "players",
            value: formatInt(data.players),
            label: "players since Nov 25",
          },
          {
            key: "new",
            value: formatInt(data.newThisWeek),
            label: "new this week",
          },
          {
            key: "day",
            value: formatInt(data.playedLastDay),
            label: "played in the last day",
          },
          ...(data.peakOnline === 0
            ? []
            : [
                {
                  key: "peak",
                  value: formatInt(data.peakOnline),
                  label: "most online at once",
                },
              ]),
        ]}
      />
    </Panel>
  );
}

/** Who is on now, and who joined most recently. Each hides when empty. */
export function SummaryPanels({
  data,
}: {
  readonly data: PlayerDirectorySummary;
}): ReactNode {
  return (
    <>
      {data.online.length === 0 ? null : (
        <Panel
          flush
          variant="minor"
          title={`Online now · ${formatInt(data.online.length)} of ${formatInt(data.maxPlayers)}`}
        >
          <ul className="playersList">
            {data.online.map((player) => (
              <li key={player.uuid}>
                <div>
                  <PlayerLink {...player} />
                  <div className="stormMuted playersWhere">
                    {formatWorldLabel(player.world)}
                    {player.afk ? " · away" : ""}
                  </div>
                </div>
                <span>
                  {formatDurationMs(
                    Date.parse(data.generatedAt) -
                      Date.parse(player.sessionStartedAt),
                  )}
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {data.newest.length === 0 ? null : (
        <Panel flush variant="minor" title="Newest of these">
          <ul className="playersList">
            {data.newest.map((player) => (
              <li key={player.uuid}>
                <PlayerLink {...player} />
                <span>
                  {formatShortDay(player.firstSeenAt, data.generatedAt)}
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </>
  );
}
