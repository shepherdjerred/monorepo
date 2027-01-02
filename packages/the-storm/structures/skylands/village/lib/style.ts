/** What sets one family of villages apart from another. */
import type { Kit } from "@shepherdjerred/mc-build/components/solids/index.ts";
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import type { House, Opening } from "./house.ts";

export type Palette = {
  /** Foundation and plinth. */
  base: Material;
  wall: Material;
  /** Walls above the eaves. */
  gable: Material;
  /** Log ids: upright posts, and level beams. */
  post: string;
  beam: string;
  /** Floors of the first room, and of every other. */
  floors: readonly [day: Material, night: Material];
  planks: string;
  stairs: string;
  slab: string;
  fence: string;
  door: string;
  trapdoor: string;
  shelf: string;
  glass: string;
  /** Hearths: a full block, its stairs and its wall. */
  stone: Material;
  /** Chimneys, when they are not of the hearth's stone. */
  flue?: Material;
  stoneStairs: string;
  stoneWall: string;
  roof: Kit;
  trim: Kit;
  /** Colours of the bedding and the rug. */
  bed: string;
  rug: readonly [edge: string, middle: string];
  pot: string;
};

export type Style = {
  palette: Palette;
  /** 1 sets the walls back behind a timber frame; 0 has them flush. */
  relief: 0 | 1;
  /** Height of the floor over the ground. */
  floor: number;
  /** Stands on posts, with the ground left open beneath. */
  stilts?: boolean;
  /** Solid from the ground to the roof, with windows cut deep. */
  thick?: boolean;
  /** Draws one window; `u` is its middle on the wall's sheet. */
  window: (house: House, opening: Opening) => void;
  /** Dresses the doorway; the door itself is already in. */
  doorway: (house: House, opening: Opening) => void;
  /** Roof ornaments and everything else that marks the style. */
  finish: (house: House) => void;
};
