import { Panel } from "@shepherdjerred/storm-theme/react";
import { MapView } from "@shepherdjerred/storm-stats/next/maps/map-view.tsx";
import {
  TownMap,
  chunksIn,
} from "@shepherdjerred/storm-stats/next/maps/town-map.tsx";
import { useMapPictures } from "@shepherdjerred/storm-stats/next/maps/use-map-pictures.ts";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import type {
  Settlement,
  TownDetail,
} from "@shepherdjerred/storm-stats/shared/next/towns.ts";
import { formatCount } from "@shepherdjerred/storm-stats/shared/format/format.ts";

/** The Frontier with its towns. Not there until there is a picture. */
export function WherePeopleLive({
  towns,
}: {
  readonly towns: readonly Settlement[];
}) {
  const picture = useMapPictures().world("frontier");
  if (picture === undefined) return null;
  if (towns.every((town) => chunksIn(town, "frontier").length === 0))
    return null;
  return (
    <Panel title="Where people live" note="Frontier from above">
      <TownMap
        picture={picture}
        label="Frontier from above with its towns"
        towns={towns}
      />
    </Panel>
  );
}

/** A card for each town that has a close-up; the table below lists them all. */
export function TownCards({
  towns,
}: {
  readonly towns: readonly Settlement[];
}) {
  const pictures = useMapPictures();
  const cards = towns.flatMap((town) => {
    const picture = town.kind === "town" ? pictures.town(town.name) : undefined;
    return picture === undefined ? [] : [{ town, picture }];
  });
  if (cards.length === 0) return null;
  return (
    <Panel title="Towns from above">
      <ul className="townsCards">
        {cards.map(({ town, picture }) => (
          <li key={town.name}>
            <SiteLink href={`/towns/${encodeURIComponent(town.name)}`}>
              <MapView
                picture={picture}
                label=""
                land={[
                  { name: town.name, chunks: chunksIn(town, picture.map) },
                ]}
              />
              <b>{town.name}</b>
              <span className="stormMuted">
                {formatCount(town.members, "member")},{" "}
                {formatCount(town.claims, "chunk")}
              </span>
            </SiteLink>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/** One town's close-up with its land outlined. */
export function TownPicture({ town }: { readonly town: TownDetail }) {
  const picture = useMapPictures().town(town.name);
  if (picture === undefined || town.kind !== "town") return null;
  return (
    <Panel>
      <MapView
        picture={picture}
        label={`${town.name} from above, with its land outlined`}
        land={[{ name: town.name, chunks: chunksIn(town, picture.map) }]}
      />
    </Panel>
  );
}
