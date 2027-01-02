import type { ReactNode } from "react";
import type {
  DatedEvent,
  EventActivity,
  LiveActivity,
  LiveEvent,
} from "@shepherdjerred/storm-stats/shared/next/events.ts";
import { shortDate } from "@shepherdjerred/storm-stats/shared/next/events-dates.ts";
import { PlayerLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import { Picture } from "@shepherdjerred/storm-stats/next/ui/picture.tsx";
import {
  formatCount,
  formatDateTime,
  formatInt,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { ACTIVITY_LOOKS } from "./event-art.ts";

function GoalProgress({
  name,
  live,
  howTo,
}: {
  readonly name: string;
  readonly live: LiveActivity;
  readonly howTo: string | null;
}) {
  const reached = live.total >= live.target;
  return (
    <>
      <progress
        aria-label={`${name} goal`}
        max={live.target}
        value={Math.min(live.total, live.target)}
      />
      <p>
        {reached ? <b>Goal reached. </b> : null}
        {formatInt(live.total)} of {formatInt(live.target)}
      </p>
      {howTo === null ? null : <p>{howTo}</p>}
    </>
  );
}

function Standing({
  activity,
  live,
  shown,
}: {
  readonly activity: EventActivity;
  readonly live: LiveActivity;
  readonly shown: number;
}) {
  const leaders = live.leaders.slice(0, shown);
  return (
    <div className="eventStanding">
      <h3>
        <Picture file={ACTIVITY_LOOKS[activity.kind].picture} />
        {activity.name}
        <span className="eventPlayers">
          {formatCount(live.participants, "player")}
        </span>
      </h3>
      {activity.kind === "goal" && live.target > 0 ? (
        <GoalProgress name={activity.name} live={live} howTo={activity.howTo} />
      ) : (
        <p>{activity.rules.join(" ")}</p>
      )}
      {leaders.length === 0 ? (
        // A goal with progress has no one to name, which isn't the same as none.
        activity.kind === "goal" && live.total > 0 ? null : (
          <p>No standings yet.</p>
        )
      ) : (
        <ol aria-label={`${activity.name} standings`}>
          {leaders.map((leader, index) => (
            <li key={leader.uuid}>
              <span className="eventRank">{index + 1}</span>
              <PlayerLink {...leader} />
              <b className="eventScore">
                {formatInt(leader.value)}
                {activity.outOf === null
                  ? null
                  : ` of ${formatInt(activity.outOf)}`}
              </b>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/**
 * An event's activities: standings for those the game server reports, and a
 * line each for the rest.
 */
export function Activities({
  event,
  live,
  shown,
}: {
  readonly event: DatedEvent;
  readonly live: LiveEvent | null;
  /** How many places each table lists. */
  readonly shown: number;
}): ReactNode {
  const reported = event.activities.flatMap((activity) => {
    const found = live?.activities.find(({ id }) => id === activity.id);
    return found === undefined ? [] : [{ activity, live: found }];
  });
  const rest = event.activities.filter(
    (activity) => !reported.some((entry) => entry.activity === activity),
  );
  return (
    <>
      {reported.length === 0 ? null : (
        <div className="eventStandings">
          {reported.map((entry) => (
            <Standing key={entry.activity.id} {...entry} shown={shown} />
          ))}
        </div>
      )}
      <ul className="eventAlso">
        {rest.map((activity) => (
          <li key={activity.id}>
            <Picture
              file={ACTIVITY_LOOKS[activity.kind].picture}
              size={24}
              slot
            />
            <span>
              <b>{activity.name}</b>
              <span>
                {live !== null && activity.kind === "shop"
                  ? `Open until ${shortDate(event.occurrence.shopUntil)}`
                  : ACTIVITY_LOOKS[activity.kind].label}
              </span>
            </span>
          </li>
        ))}
        {live === null ? null : (
          <li>
            <Picture file={ACTIVITY_LOOKS.npc.picture} size={24} slot />
            <span>
              <b>Your progress</b>
              <span>Type /{event.command} in game</span>
            </span>
          </li>
        )}
      </ul>
      {live === null || reported.length === 0 ? null : (
        <p className="eventUpdated">
          Standings as of {formatDateTime(live.capturedAt)}
        </p>
      )}
    </>
  );
}
