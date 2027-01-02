import type { ReactNode } from "react";
import { DataPanel } from "@shepherdjerred/storm-stats/next/ui/data-panel.tsx";
import { TownLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import type {
  TownDetail,
  TownsResponse,
} from "@shepherdjerred/storm-stats/shared/next/towns.ts";
import {
  formatCalendarDayLabel,
  formatCount,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";

/** The game gives no number below this many, so none is shown. */
const FEW = "fewer than 5 visitors";

export function MostVisited({
  mostVisited,
}: {
  readonly mostVisited: TownsResponse["mostVisited"];
}): ReactNode {
  return (
    <DataPanel
      title={
        mostVisited === null || mostVisited.isLastWeek
          ? "Most visited last week"
          : `Most visited, week of ${formatCalendarDayLabel(mostVisited.weekStart)}`
      }
      variant="minor"
      hasData={mostVisited !== null}
      countedSince="town_visits"
    >
      <ol className="townsList">
        {mostVisited?.towns.map(({ name, visitors }) => (
          <li key={name}>
            <TownLink name={name} />
            <b>{formatCount(visitors, "visitor")}</b>
          </li>
        ))}
      </ol>
    </DataPanel>
  );
}

export function Visits({
  visits,
}: {
  readonly visits: TownDetail["visits"];
}): ReactNode {
  return (
    <DataPanel
      title="Visitors each week"
      variant="minor"
      hasData={visits !== null}
      countedSince="town_visits"
    >
      <ul className="townsList">
        {visits?.map(({ weekStart, visitors }) => (
          <li key={weekStart}>
            <span>Week of {formatCalendarDayLabel(weekStart)}</span>
            {visitors === null ? (
              <b className="stormMuted">{FEW}</b>
            ) : (
              <b>{formatCount(visitors, "visitor")}</b>
            )}
          </li>
        ))}
      </ul>
      <p className="townsNote stormMuted">
        Different people from outside the town.
      </p>
    </DataPanel>
  );
}
