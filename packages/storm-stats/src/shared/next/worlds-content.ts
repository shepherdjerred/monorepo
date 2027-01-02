/**
 * What each world is, from the game server's settings.
 * `worlds-content.test.ts` compares these numbers with those files.
 */
import type { WorldId } from "./worlds.ts";

export const CREATIVE_BORDER_RADIUS = 1500;
/** Half of a plot's width, rounded up. */
export const CREATIVE_PLOT_HALF_WIDTH = 41;

/** Mob levels by blocks from spawn, at the Overworld's scale. */
export const MOB_LEVEL_BANDS = [
  { from: 0, min: 1, max: 1 },
  { from: 300, min: 1, max: 2 },
  { from: 1000, min: 2, max: 6 },
  { from: 2500, min: 5, max: 12 },
  { from: 5000, min: 12, max: 26 },
  { from: 7500, min: 26, max: 48 },
  { from: 10_000, min: 48, max: 66 },
  { from: 14_000, min: 66, max: 84 },
  { from: 18_000, min: 84, max: 100 },
] as const;

export type WorldFacts = {
  readonly blurb: string;
  /** Blocks from the centre to the world border. */
  readonly radius: number;
  /** How many Overworld blocks one block here counts as, or null: no levels. */
  readonly mobScale: number | null;
  /** Old builds restored there. */
  readonly oldBuilds: number;
  readonly questGivers: number;
};

export const WORLD_FACTS: Readonly<Record<WorldId, WorldFacts>> = {
  frontier: {
    blurb:
      "The main survival world. Claim land, start a town, and build anywhere inside the border.",
    radius: 8000,
    mobScale: 1,
    oldBuilds: 0,
    questGivers: 0,
  },
  world: {
    blurb:
      "Home of Spawn, and the server's original world, restored. Come for quests, shops and the Colosseum.",
    radius: 7000,
    mobScale: 1,
    oldBuilds: 223,
    questGivers: 30,
  },
  map2: {
    blurb:
      "The second world, restored. It is the biggest map on the server, so mobs near its border are tougher than any in Frontier or Hearthland.",
    radius: 12_000,
    mobScale: 1,
    oldBuilds: 52,
    questGivers: 0,
  },
  skylands: {
    blurb:
      "Floating islands above the void. Ride a launch tower into the sky and glide to the next island.",
    radius: 3000,
    mobScale: 6.25,
    oldBuilds: 0,
    questGivers: 0,
  },
  world_nether: {
    blurb:
      "One Nether, shared by every survival world. Your portal takes you back to the world you came from.",
    radius: 5000,
    mobScale: 4,
    oldBuilds: 0,
    questGivers: 0,
  },
  world_the_end: {
    blurb:
      "Dragon fights, End cities and elytra. Mobs here never level up, however far out you go.",
    radius: 4000,
    mobScale: null,
    oldBuilds: 0,
    questGivers: 0,
  },
  creative: {
    blurb:
      "Your own plot, unlimited blocks and WorldEdit. Nothing you carry comes in or goes out.",
    radius: CREATIVE_BORDER_RADIUS,
    mobScale: null,
    oldBuilds: 0,
    questGivers: 0,
  },
};

/** The levels a world's mobs have, out to its border. */
export function mobLevels(
  id: WorldId,
): { from: number; min: number; max: number }[] {
  const { mobScale, radius } = WORLD_FACTS[id];
  if (mobScale === null) return [];
  return MOB_LEVEL_BANDS.flatMap(({ from, min, max }) =>
    from / mobScale < radius ? [{ from: from / mobScale, min, max }] : [],
  );
}

/** The Skylands launch towers, where each stands (x east, z south). */
export const TOWERS = [
  { id: "H", x: 10, z: 74 },
  { id: "I1", x: 890, z: 586 },
  { id: "I2", x: 10, z: 1114 },
  { id: "I3", x: -966, z: 565 },
  { id: "I4", x: -998, z: -566 },
  { id: "I5", x: -6, z: -1062 },
  { id: "I6", x: 981, z: -598 },
  { id: "O1", x: 2330, z: 5 },
  { id: "O2", x: 1978, z: 1109 },
  { id: "O3", x: 1130, z: 2019 },
  { id: "O4", x: 5, z: 2282 },
  { id: "O5", x: -1158, z: 1989 },
  { id: "O6", x: -1990, z: 1242 },
  { id: "O7", x: -2283, z: 5 },
  { id: "O8", x: -2011, z: -1158 },
  { id: "O9", x: -1190, z: -1974 },
  { id: "O10", x: 58, z: -2278 },
  { id: "O11", x: 1162, z: -1974 },
  { id: "O12", x: 1861, z: -1147 },
] as const;
