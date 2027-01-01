import {
  getChampionDisplayName as getChampionDisplayNameFromRegistry,
  resolveChampionKey as resolveChampionKeyFromRegistry,
  getAllChampions as getAllChampionsFromRegistry,
} from "@scout-for-lol/data";

/**
 * Get the human display name for a champion by id, e.g. "Twisted Fate",
 * "Vel'Koz", "Wukong", "Locke".
 *
 * @param championId Champion ID
 */
export function getChampionDisplayName(championId: number): string {
  return getChampionDisplayNameFromRegistry(championId);
}

/**
 * Get all champions as an array sorted alphabetically by display name.
 */
export function getAllChampions(): { name: string; id: number }[] {
  return getAllChampionsFromRegistry().map((c) => ({
    name: c.name,
    id: c.id,
  }));
}

/**
 * Resolve a Riot champion ID to the Data Dragon champion key (e.g. 64 -> "LeeSin", 888 -> "Renata").
 */
export function resolveChampionKey(championId: number): string {
  return resolveChampionKeyFromRegistry(championId);
}
