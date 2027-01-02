import type { QueueType } from "#src/model/core/state.ts";
import {
  COMPETITIVE_PROGRESSION_CATALOG,
  type HallQueueFamilyId,
} from "#src/model/progression/catalog.ts";

/** One map, one set of rules: its ranked, unranked and Clash games compare. */
const SHARED_MODES: Partial<Record<HallQueueFamilyId, string>> = {
  ranked_sr: "Summoner's Rift",
  unranked_sr: "Summoner's Rift",
  sr_clash: "Summoner's Rift",
  aram: "ARAM",
  aram_clash: "ARAM",
};

/**
 * Games whose numbers can be compared: the Hall of Fame's queue families, with
 * a map's own families put together. Custom and tournament games are in none,
 * because a lobby can be played by any rules.
 */
export const GAME_MODES: readonly {
  readonly label: string;
  readonly queues: readonly QueueType[];
}[] = [
  ...Map.groupBy(
    COMPETITIVE_PROGRESSION_CATALOG.hall.queueFamilies,
    (family) => SHARED_MODES[family.id] ?? family.label,
  ),
].map(([label, families]) => ({
  label,
  queues: families.flatMap((family) => family.queues),
}));
