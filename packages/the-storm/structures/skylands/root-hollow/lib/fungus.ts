/** Somebody slept here, under a shelf fungus as wide as a house. */
import { lantern } from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import { ROOM } from "./dig.ts";
import type { Side } from "./side.ts";

/** Shelves of fungus out of the outer wall: red caps over glowing gills. */
function shelves({ t, x }: Side): void {
  for (const [y, z, r] of [
    [-4, -2, 7.4],
    [-6, 3, 5.6],
    [ROOM, -5, 3.4],
  ] as const) {
    const from = (a: number, c: number): number =>
      Math.hypot(a - x(21), (c - z) * 0.9);
    const disc = (level: number, reach: number, block: Material): void => {
      t.fill(
        [x(21) - 8, level, -11, x(21) + 8, level, 11],
        block,
        (a, b, c) => from(a, c) < reach && t.free(a, b, c),
      );
    };
    disc(y, r, "red_mushroom_block");
    if (y === ROOM) continue;
    disc(y - 1, r - 1.2, (a, _y, c) => {
      const gill = Math.round(from(a, c)) % 2 === 1;
      return gill ? "pearlescent_froglight" : "mushroom_stem";
    });
  }
}

/** A bed on the lowest shelf, a rug, a table with half a meal. */
function den({ t, set, x, facing, out }: Side): void {
  const { ctx, mat } = t;
  const bed = (u: number, part: "head" | "foot"): void => {
    set(u, ROOM, 6, mat.block("brown_bed", { facing: facing.out, part }));
  };
  bed(14, "foot");
  bed(15, "head");
  set(16, ROOM, 6, mat.block("barrel", { facing: "up" }));
  lantern(ctx, [x(16), ROOM + 1, 6], false);
  for (let u = 11; u <= 13; u += 1)
    for (let z = -1; z <= 2; z += 1) set(u, ROOM, z, "orange_carpet");
  set(12, ROOM, 0, "dark_oak_fence");
  set(12, ROOM + 1, 0, "dark_oak_pressure_plate");
  set(
    11,
    ROOM,
    0,
    mat.stairs("dark_oak_stairs", {
      ascend: out === "left" ? "right" : "left",
    }),
  );
  set(13, ROOM, -8, "cauldron");
  set(12, ROOM, -8, mat.block("decorated_pot", { facing: facing.inward }));
  for (const [u, z] of [
    [10, 5],
    [14, -6],
    [9, -4],
  ] as const)
    set(u, ROOM, z, "brown_mushroom");
}

export function fungus(side: Side): void {
  shelves(side);
  den(side);
}
