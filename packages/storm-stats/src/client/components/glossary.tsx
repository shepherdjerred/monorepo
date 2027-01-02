import { ACTIVITY_GROUPS } from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  activityGroupDescription,
  activityGroupLabel,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { activityGroupPillClass } from "@shepherdjerred/storm-stats/client/activity-group-pill.ts";

/**
 * Collapsed glossary for the stats jargon. The definitions mirror the server:
 * computeActivityIndex in src/server/time.ts, AFK time as connected minus
 * active, and Skill Power as the sum of a player's skill levels.
 */
export function StatsGlossary({
  summary = "What do these terms mean?",
  showSkillPower = false,
}: {
  readonly summary?: string;
  readonly showSkillPower?: boolean;
}) {
  return (
    <details className="help-disclosure">
      <summary>{summary}</summary>
      <dl className="help-disclosure-body">
        <dt>Activity Index</dt>
        <dd>
          A score from 0 to 5 based on active playtime over the last three
          weeks. The most recent week counts the most (weighted 3, 2 and 1), so
          the score drops quickly when someone stops playing.
        </dd>
        <dt>Activity groups</dt>
        <dd>
          <ul className="help-group-list">
            {ACTIVITY_GROUPS.map((group) => (
              <li key={group}>
                <span className={activityGroupPillClass(group)}>
                  {activityGroupLabel(group)}
                </span>{" "}
                {activityGroupDescription(group)}.
              </li>
            ))}
          </ul>
        </dd>
        <dt>Connected vs Active</dt>
        <dd>
          Connected is all time logged in to the server. Active is connected
          time minus time spent AFK.
        </dd>
        {showSkillPower ? (
          <>
            <dt>Skill Power</dt>
            <dd>The sum of a player’s levels across every skill.</dd>
          </>
        ) : null}
      </dl>
    </details>
  );
}
