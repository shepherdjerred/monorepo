/**
 * The two rooms in the roots mirror each other, so each is furnished in one
 * frame: `u` runs outwards from the middle of the tree, z is unchanged. The
 * doors are at the inner corners, u 7, z -7 (or -9) and z 10.
 */
import type { Dir, Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import type { Timber } from "./timber.ts";

export type Side = {
  t: Timber;
  /** 0 for the first room, 1 for the second. */
  index: 0 | 1;
  /** World x of a distance from the middle. */
  x: (u: number) => number;
  out: Extract<Dir, "left" | "right">;
  inward: Extract<Dir, "left" | "right">;
  /** Compass names of the same two directions. */
  facing: { out: "east" | "west"; inward: "east" | "west" };
  set: (u: number, y: number, z: number, material: Material) => void;
};

export function bothSides(t: Timber): Side[] {
  const put =
    (m: number): Side["set"] =>
    (u, y, z, material) => {
      t.ctx.set(u * m, y, z, material);
    };
  return [
    {
      t,
      index: 0,
      x: (u) => -u,
      out: "left",
      inward: "right",
      facing: { out: "west", inward: "east" },
      set: put(-1),
    },
    {
      t,
      index: 1,
      x: (u) => u,
      out: "right",
      inward: "left",
      facing: { out: "east", inward: "west" },
      set: put(1),
    },
  ];
}
