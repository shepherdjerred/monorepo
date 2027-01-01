import type { ReactNode } from "react";
import { Carousel } from "@shepherdjerred/storm-theme/react";
import { resolveTheme } from "@shepherdjerred/storm-theme";
import { eventScenery } from "@shepherdjerred/storm-stats/next/events/event-art.ts";
import { useMapPictures } from "@shepherdjerred/storm-stats/next/maps/use-map-pictures.ts";
import { BANNERS } from "@shepherdjerred/storm-stats/next/worlds/banners.ts";
import type {
  Backdrop,
  HighlightsResponse,
} from "@shepherdjerred/storm-stats/shared/next/overview-highlights.ts";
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

/** A picture for every slide: from above where there is one. */
function backdropImage(
  backdrop: Backdrop,
  pictures: ReturnType<typeof useMapPictures>,
) {
  const above =
    backdrop.kind === "town"
      ? pictures.town(backdrop.name)
      : backdrop.kind === "world" && backdrop.fromAbove
        ? pictures.world(backdrop.world)
        : undefined;
  if (above !== undefined)
    return {
      image: above.url,
      imageSize: { width: above.width, height: above.height },
    };
  if (backdrop.kind !== "season" && backdrop.world !== null)
    return { image: BANNERS[backdrop.world] };
  const season = resolveTheme("auto", true, new Date());
  return { image: eventScenery(season, "desktop") };
}

export function Highlights({
  data,
  week,
}: {
  readonly data: HighlightsResponse;
  readonly week: OverviewWeekResponse | undefined;
}): ReactNode {
  const pictures = useMapPictures();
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
          ...backdropImage(highlight.backdrop, pictures),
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
