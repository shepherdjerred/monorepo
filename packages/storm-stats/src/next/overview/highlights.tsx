import type { ReactNode } from "react";
import { Carousel } from "@shepherdjerred/storm-theme/react";
import type { HighlightsResponse } from "@shepherdjerred/storm-stats/shared/next/overview-highlights.ts";
import type { OverviewWeekResponse } from "@shepherdjerred/storm-stats/shared/next/overview.ts";
import { formatInt } from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { Head } from "./parts.tsx";

export function WeekNumbers({
  data,
}: {
  readonly data: OverviewWeekResponse;
}): ReactNode {
  return (
    <>
      <span>
        <b>{formatInt(data.players)}</b> players in 7 days
      </span>
      <span>
        <b>{formatInt(data.newPlayers)}</b> new{" "}
        {data.newPlayers === 1 ? "face" : "faces"}
      </span>
      <span>
        <b>{formatInt(data.hours)}</b> hours played
      </span>
    </>
  );
}

export function Highlights({
  data,
  week,
}: {
  readonly data: HighlightsResponse;
  readonly week: OverviewWeekResponse | undefined;
}): ReactNode {
  return (
    <div className="stormPanel overviewHighlights">
      <Carousel
        label="Highlights"
        summary={
          week === undefined || week.players === 0 ? undefined : (
            <WeekNumbers data={week} />
          )
        }
        slides={data.highlights.map((highlight) => ({
          id: highlight.id,
          title: highlight.title,
          text: highlight.text,
          action: { label: highlight.action, href: highlight.href },
          icon:
            highlight.player === null ? undefined : (
              <Head player={highlight.player} />
            ),
        }))}
      />
    </div>
  );
}
