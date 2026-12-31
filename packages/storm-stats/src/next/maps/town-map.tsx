import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import type { MapPicture } from "@shepherdjerred/storm-stats/shared/map-pictures.ts";
import type { TownLand } from "@shepherdjerred/storm-stats/shared/next/towns.ts";
import { middle } from "./land-path.ts";
import { MapView } from "./map-view.tsx";

type Town = { readonly name: string; readonly land: readonly TownLand[] };

/** A town's claimed chunks in one world. */
export const chunksIn = (town: Town, world: string) =>
  town.land.find((entry) => entry.world === world)?.chunks ?? [];

/**
 * A world from above with its towns outlined and numbered, and the numbers
 * named below, each a link to its town.
 */
export function TownMap({
  picture,
  label,
  towns,
}: {
  readonly picture: MapPicture;
  readonly label: string;
  readonly towns: readonly Town[];
}) {
  const { minX, minZ, maxX, maxZ } = picture.bounds;
  const shown = towns.flatMap((town) => {
    const chunks = chunksIn(town, picture.map);
    return chunks.length === 0 ? [] : [{ name: town.name, chunks }];
  });
  return (
    <>
      <div className="mapsMarked">
        <MapView picture={picture} label={label} land={shown} />
        {shown.map(({ name, chunks }, index) => {
          const { x, z } = middle(chunks);
          return (
            <span
              key={name}
              className="mapsNumber"
              aria-hidden="true"
              style={{
                insetInlineStart: `${String(((x - minX) / (maxX - minX)) * 100)}%`,
                insetBlockStart: `${String(((z - minZ) / (maxZ - minZ)) * 100)}%`,
              }}
            >
              {index + 1}
            </span>
          );
        })}
      </div>
      {shown.length === 0 ? null : (
        <ol className="mapsKey">
          {shown.map(({ name }, index) => (
            <li key={name}>
              <b aria-hidden="true">{index + 1}</b>
              <SiteLink href={`/towns/${encodeURIComponent(name)}`}>
                {name}
              </SiteLink>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
