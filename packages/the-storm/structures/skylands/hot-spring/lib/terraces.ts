/** Terraces: seven pools step down a pale mound from the vent at the back. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  door,
  room,
} from "@shepherdjerred/mc-build/components/skyrooms/index.ts";
import {
  beam,
  cutCopper,
  gable,
  lantern,
  porthole,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { bathThings, bubbles, crust, pool, vent } from "./water.ts";

type Terrace = { x: number; z: number; r: number; top: number };
const TERRACES: readonly Terrace[] = [
  { x: 3, z: -5, r: 2.9, top: 4 },
  { x: -1, z: -2, r: 2.9, top: 3 },
  { x: 5, z: -1, r: 2.8, top: 2 },
  { x: 1, z: 2, r: 2.8, top: 1 },
  { x: 6, z: 4, r: 2.5, top: 0 },
  { x: 2, z: 6, r: 2.5, top: -1 },
];

/** Height of the ground a column would have: each terrace is a round shelf. */
function shelf(x: number, z: number): number {
  let high = -2;
  for (const t of TERRACES)
    if (Math.hypot(x - t.x, z - t.z) < t.r + 1.1) high = Math.max(high, t.top);
  return high;
}

const wet = (t: Terrace, x: number, z: number): number => {
  const inner = t.r - Math.hypot((x - t.x) * 0.95, z - t.z);
  return inner > 0 && shelf(x, z) === t.top ? (inner > 1.3 ? 2 : 1) : 0;
};

function bathHut(ctx: BuildContext): void {
  const at = { x: -9, z: 2, w: 6, d: 6 };
  room(
    ctx,
    { ...at, y: 0, h: 4 },
    {
      wall: "spruce_planks",
      floor: "dark_oak_planks",
      post: "stripped_spruce_log",
      base: "stone_bricks",
    },
  );
  gable(
    ctx,
    { x: -8, z: 2, w: 5, d: 6, y: 4 },
    { ridge: "z", kit: cutCopper("waxed_oxidized"), infill: "spruce_planks" },
  );
  door(ctx, [-4, 0, 5], "right", "spruce_door");
  porthole(ctx, [-6, 2, 7], "front");
  ctx.fill({ x: -9, y: 2, z: 4, w: 1, h: 1, d: 2 }, "glass_pane");
  bathThings(ctx, [-8, 0, 3]);
  ctx.set(-8, 0, 6, "chest[facing=east,type=single]");
  ctx.set(-8, 0, 5, "cauldron");
  beam(ctx, [-8, 4, 4], [-5, 4, 4], "stripped_dark_oak_log");
  lantern(ctx, [-6, 3, 4], true);
}

export function terraces(ctx: BuildContext): void {
  const wall = crust(ctx);
  for (const [x, , z] of cellsIn([-8, 0, -9, 9, 0, 9])) {
    const high = shelf(x, z);
    if (high > -2) ctx.fill({ x, y: -3, z, w: 1, h: high + 4, d: 1 }, wall);
  }
  // Highest first, so a lower pool never cuts the bank of the one above.
  for (const t of TERRACES) {
    const bounds = [
      Math.max(-8, t.x - 4),
      Math.max(-9, t.z - 4),
      Math.min(9, t.x + 4),
      Math.min(9, t.z + 4),
    ] as const;
    pool(ctx, bounds, (x, z) => wet(t, x, z), { top: t.top, lip: wall });
    for (const [x, , z] of cellsIn([t.x - 4, 0, t.z - 4, t.x + 4, 0, t.z + 4]))
      if (
        wet(t, x, z) === 0 &&
        shelf(x, z) === t.top &&
        ctx.noise(x * 6, z * 6, { scale: 2 }) > 0.56
      )
        ctx.set(x, t.top + 1, z, "diorite_slab[type=bottom]");
  }
  bubbles(ctx, [3, 4, -5], 2);
  bubbles(ctx, [1, 1, 2], 2);
  vent(ctx, [-2, 1, -7], 5);
  vent(ctx, [7, 1, -7], 3);
  // Steps of crust up the left side, from the hut to the top.
  for (const [x, y, z] of [
    [-3, 0, 2],
    [-4, 1, 0],
    [-4, 1, 1],
    [-5, 2, -1],
  ] as const)
    ctx.fill({ x, y: 0, z, w: 2, h: y + 1, d: 1 }, wall);
  bathHut(ctx);
  lantern(ctx, [-4, 2, 0], false);
}
