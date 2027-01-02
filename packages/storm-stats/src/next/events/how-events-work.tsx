import { Panel } from "@shepherdjerred/storm-theme/react";

const GUIDE = "https://docs.ts-mc.net/adventures/seasonal-events/";

/** What holds for every event, as the Docs guide tells it. */
export function HowEventsWork() {
  return (
    <Panel id="how" title="How events work">
      <ul className="eventList">
        <li>
          Type <code>/seasonal</code> in game to see what’s running, what’s next
          and your progress.
        </li>
        <li>
          Doors: right-click a marked door near Spawn. Hunts: right-click the
          floating collectibles to record a find.
        </li>
        <li>
          Server goals fill a boss bar. Reach the minimum yourself to share each
          milestone’s reward.
        </li>
        <li>
          Each event has its own currency. Where an event has a shop, spend it
          there; those shops stay open for a few days afterwards.
        </li>
        <li>
          Days change at midnight Pacific. Rewards earned while you’re away are
          waiting when you join.
        </li>
      </ul>
      <p>
        <a href={GUIDE}>Read the full guide</a>
      </p>
    </Panel>
  );
}
