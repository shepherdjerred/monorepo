/** Each world's picture. They show places only: no player, name or chat. */
import type { WorldId } from "@shepherdjerred/storm-stats/shared/next/worlds.ts";
import creative from "./banners/creative.jpg";
import frontier from "./banners/frontier.jpg";
import map2 from "./banners/map2.jpg";
import skylands from "./banners/skylands.jpg";
import world from "./banners/world.jpg";
import nether from "./banners/world_nether.jpg";
import end from "./banners/world_the_end.jpg";

export const BANNERS: Readonly<Record<WorldId, string>> = {
  frontier,
  world,
  map2,
  skylands,
  world_nether: nether,
  world_the_end: end,
  creative,
};
