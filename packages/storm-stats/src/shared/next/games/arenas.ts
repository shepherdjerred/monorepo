/** The server's arenas: floor plans, bosses, vaults and classes. */
import {
  ArenaCatalogSchema,
  type SurvivalArena,
  type SurvivalArenaId,
} from "./arena-schema.ts";
import data from "./arenas.json";

export const ARENA_CATALOG = ArenaCatalogSchema.parse(data);

export function survivalArena(id: SurvivalArenaId): SurvivalArena {
  const arena = ARENA_CATALOG.survival.find((entry) => entry.id === id);
  if (arena === undefined) throw new Error(`No arena "${id}"`);
  return arena;
}
