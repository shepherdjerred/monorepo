/** The names of the game server's kits and maps. */
import { inWords } from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import { GameCatalogSchema } from "./catalog-schema.ts";
import data from "./catalog.json";

export const GAME_CATALOG = GameCatalogSchema.parse(data);

const KIT_NAMES = new Map(GAME_CATALOG.kits.map((kit) => [kit.id, kit.name]));
const MAP_NAMES = new Map(GAME_CATALOG.maps.map((map) => [map.id, map.name]));

/** A stored kit or map can be one the server has since removed. */
export function kitName(id: string): string {
  return KIT_NAMES.get(id.toLowerCase()) ?? inWords(id.toLowerCase());
}

export function mapName(id: string): string {
  return MAP_NAMES.get(id) ?? inWords(id);
}
