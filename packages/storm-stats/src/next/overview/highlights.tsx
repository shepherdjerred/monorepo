import type { ReactNode } from "react";
import arenaArt from "@shepherdjerred/storm-theme/mob-arena.jpg";
import { Carousel } from "@shepherdjerred/storm-theme/react";
import { resolveTheme } from "@shepherdjerred/storm-theme";
import { eventScenery } from "@shepherdjerred/storm-stats/next/events/event-art.ts";
import { ItemIcon } from "@shepherdjerred/storm-stats/next/items/item-icon.tsx";
import { useMapPictures } from "@shepherdjerred/storm-stats/next/maps/use-map-pictures.ts";
import { BANNERS } from "@shepherdjerred/storm-stats/next/worlds/banners.ts";
import type {
  Backdrop,
  Highlight,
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
  if (backdrop.kind === "arena")
    // A narrow slide crops the sides; this keeps the picture's watermark.
    return {
      image: arenaArt,
      imagePosition: "right",
      imageSize: { width: 720, height: 405 },
    };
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

/** The item a slide is about, or else the head of the person. */
function slotPicture({ item, player }: Highlight): ReactNode {
  if (item !== null) return <ItemIcon id={item} size={32} />;
  return player === null ? undefined : <Head player={player} />;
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
          icon: slotPicture(highlight),
        }))}
      />
    </div>
  );
}
