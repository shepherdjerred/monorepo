/** Where a successor was being grown: one young tree, and trays of seedlings. */
import { ROOM } from "./dig.ts";
import type { Side } from "./side.ts";

const SEEDLINGS = [
  "potted_azalea_bush",
  "potted_fern",
  "potted_pale_oak_sapling",
  "potted_cherry_sapling",
  "potted_flowering_azalea_bush",
] as const;

/** A young tree in a ring of mud brick, with berries in its branches. */
function youngTree({ t, x, set }: Side): void {
  const { ctx, mat } = t;
  for (let u = 11; u <= 17; u += 1)
    for (let z = -3; z <= 3; z += 1) {
      const d = Math.hypot(u - 14, z);
      if (d > 3.3) continue;
      set(u, ROOM, z, d > 2.3 ? "mud_bricks" : "moss_block");
    }
  for (let y = ROOM + 1; y < -5; y += 1)
    set(14, y, 0, mat.axis("cherry_log", "y"));
  t.fill(
    [x(14) - 4, -6, -4, x(14) + 4, -4, 4],
    t.leaves("cherry_leaves"),
    (a, y, z) =>
      Math.hypot(a - x(14), (y + 5) * 1.8, z) < 3.7 && t.free(a, y, z),
  );
  for (const [u, z] of [
    [12, 1],
    [13, -2],
    [15, 2],
    [16, -1],
  ] as const)
    t.berries([x(u), t.free(x(u), -6, z) ? -6 : -7, z], 1);
  for (const [u, z] of [
    [13, 1],
    [15, -1],
  ] as const)
    set(u, ROOM + 1, z, "azalea");
  ctx.set(x(12), ROOM + 1, 0, "fern");
}

/** Seedlings on two shelves, and a composter to feed them. */
function trays({ t, set, facing }: Side): void {
  const { ctx, mat } = t;
  for (let k = 0; k < 4; k += 1) {
    const pot = SEEDLINGS[Math.floor(ctx.rng() * SEEDLINGS.length)];
    for (const z of [-8, 7]) {
      set(12 + k, ROOM, z, "pale_oak_slab[type=top]");
      if (k !== 1) set(12 + k, ROOM + 1, z, pot ?? "flower_pot");
    }
  }
  set(17, ROOM, 6, mat.block("composter", { level: "5" }));
  set(17, ROOM, -6, "water_cauldron[level=3]");
  set(10, ROOM, 8, mat.block("barrel", { facing: facing.inward }));
  set(18, ROOM, 0, "verdant_froglight");
  set(18, ROOM + 1, 0, "moss_carpet");
}

export function nursery(side: Side): void {
  const { t, x } = side;
  youngTree(side);
  trays(side);
  for (const [u, z] of [
    [9, -4],
    [9, 4],
    [17, -5],
    [17, 5],
    [12, -7],
    [12, 6],
  ] as const)
    for (const top of [-4, -5, -6])
      if (t.free(x(u), top, z)) {
        t.berries([x(u), top, z], 2);
        break;
      }
}
