import { Panel } from "@shepherdjerred/storm-theme/react";
import { TownMap } from "@shepherdjerred/storm-stats/next/maps/town-map.tsx";
import { MapView } from "@shepherdjerred/storm-stats/next/maps/map-view.tsx";
import { useMapPictures } from "@shepherdjerred/storm-stats/next/maps/use-map-pictures.ts";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import {
  TOWNS_API_PATH,
  TownsResponseSchema,
} from "@shepherdjerred/storm-stats/shared/next/towns.ts";
import type { WorldId } from "@shepherdjerred/storm-stats/shared/next/worlds.ts";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import { worldName } from "./names.ts";

/** The world from above, with its towns. Not there until there is a picture. */
export function FromAbovePanel({ id }: { readonly id: WorldId }) {
  const picture = useMapPictures().world(id);
  const query = useApiQuery(TOWNS_API_PATH, TownsResponseSchema);
  if (picture === undefined) return null;
  const name = worldName(id);
  const title = `${name} from above`;
  return (
    <Panel title={title}>
      <QueryRegion query={query} label="Loading towns">
        {({ towns }) =>
          towns.some((town) => town.land.some(({ world }) => world === id)) ? (
            <TownMap picture={picture} label={title} towns={towns} />
          ) : (
            <MapView picture={picture} label={title} />
          )
        }
      </QueryRegion>
    </Panel>
  );
}
