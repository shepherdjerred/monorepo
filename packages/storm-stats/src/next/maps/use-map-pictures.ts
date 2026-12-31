import { Loaded } from "@shepherdjerred/loaded";
import {
  MAP_PICTURES_API_PATH,
  MapPicturesResponseSchema,
  type MapPicture,
} from "@shepherdjerred/storm-stats/shared/map-pictures.ts";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";

const NONE: readonly MapPicture[] = [];

/**
 * The overhead pictures the server has. A page without one is complete, so a
 * list that is still loading or failed reads as having none.
 */
export function useMapPictures() {
  const { state } = useApiQuery(
    MAP_PICTURES_API_PATH,
    MapPicturesResponseSchema,
  );
  const pictures = Loaded.getOrElse(state, undefined)?.pictures ?? NONE;
  return {
    world: (map: string) =>
      pictures.find((entry) => entry.kind === "world" && entry.map === map),
    town: (name: string) =>
      pictures.find((entry) => entry.kind === "town" && entry.name === name),
  };
}
