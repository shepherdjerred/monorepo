/** The room in the head: a chair at the eyes, for whoever drove the titan. */
import type { Forge, Limb } from "./form.ts";
import { chamber } from "./cut.ts";
import { TRIM } from "./plate.ts";

export function mind(f: Forge): void {
  const shape: Limb = {
    from: [0, 31, -1],
    to: [0, 40, -1],
    size: (s) => {
      const r = 1 - Math.max(0, s - 5) ** 2 * 0.018;
      return [5.4 * r, 6.4 * r];
    },
    power: 4,
  };
  chamber(f, shape, {
    wall: ([, y]) => (y % 4 === 2 ? TRIM : "quartz_bricks"),
    floor: () => "smooth_quartz",
    ceiling: (x, z) => ((x + z) % 2 === 0 ? "light_gray_concrete" : TRIM),
  });
  // A step up to the eyes, and the chair that stands before them.
  f.box([-3, 3], [31, 32], [2, 4], "smooth_quartz");
  for (const i of [0, 1]) {
    f.box([-1, 1], [31, 30 + i], [i, i], "smooth_quartz");
    f.box(
      [-1, 1],
      [31 + i, 31 + i],
      [i, i],
      "quartz_stairs[facing=south,half=bottom]",
    );
  }
  f.set([0, 33, 3], "dark_oak_stairs[facing=north,half=bottom]");
  for (const side of [-1, 1]) {
    f.set([side * 2, 33, 4], TRIM);
    f.set([side * 2, 34, 4], "lever[face=floor,facing=north,powered=true]");
    f.set([side * 3, 33, 3], "waxed_copper_bulb[lit=true]");
  }
  // What it remembered, on shelves at the back of the skull.
  f.box([-4, -2], [31, 34], [-7, -7], "chiseled_bookshelf[facing=south]");
  f.set([-4, 31, -3], "skeleton_skull[rotation=4]");
  f.set([-4, 31, -4], "barrel[facing=up]");
  f.set([-4, 32, -4], "lantern");
  // The stair down the throat starts beside them.
  f.hollow([2, 5], [31, 33], [-7, -6]);
  f.box([3, 5], [31, 31], [-5, -5], "diorite_wall");
  f.set([0, 41, -1], "sea_lantern");
}
