/** The long vault: a nave of glass with a jungle tree through its back half. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  door,
  prune,
} from "@shepherdjerred/mc-build/components/skyrooms/index.ts";
import {
  beam,
  lantern,
  porthole,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import {
  BASE,
  bed,
  breakGlass,
  clump,
  GLASS,
  jungleTree,
  mossFloor,
  RIB,
  sprouts,
  vines,
} from "./jungle.ts";

const HALF = 6;
const [BACK, FRONT] = [-10, 9];
const SPRING = 4;

/** The arch: outside, in the skin, or inside it. */
function shell(x: number, y: number): "out" | "skin" | "in" {
  const r = y < SPRING ? Math.abs(x) : Math.hypot(x, (y - SPRING) * 1.05);
  if (r > HALF + 0.5) return "out";
  const up = Math.max(0, y + 1 - SPRING) * 1.05;
  const next = Math.max(
    Math.hypot(Math.abs(x) + 1, Math.max(0, y - SPRING) * 1.05),
    Math.hypot(x, up),
  );
  return next > HALF + 0.5 ? "skin" : "in";
}

/** The ribs are thicker than the glass, so that they hold without it. */
const thick = (x: number, y: number): boolean =>
  shell(x, y) === "in" &&
  y >= SPRING &&
  shell(Math.abs(x) + 1, y + 1) === "out";

const paneAt = (low: boolean, metal: boolean): string => {
  if (low) return BASE;
  return metal ? RIB : GLASS;
};

function house(ctx: BuildContext): void {
  for (const [x, y, z] of cellsIn([-HALF, 0, BACK, HALF, 10, FRONT])) {
    const ribbed = (z - FRONT) % 4 === 0;
    const part = ribbed && thick(x, y) ? "skin" : shell(x, y);
    if (part === "out") continue;
    const end = z === BACK || z === FRONT;
    if (part === "in" && !end) {
      ctx.set(x, y, z, ctx.AIR);
      continue;
    }
    const rib = part === "skin" && (ribbed || x === 0);
    const bar = end && (x % 3 === 0 || y === SPRING);
    ctx.set(x, y, z, paneAt(y < 2, rib || bar));
  }
  for (let z = BACK; z <= FRONT; z += 1)
    ctx.set(0, 11, z, `${RIB}_slab[type=bottom]`);
}

function entrance(ctx: BuildContext): void {
  ctx.fill({ x: -2, y: 0, z: FRONT, w: 5, h: 4, d: 1 }, RIB);
  ctx.fill({ x: -1, y: 0, z: FRONT, w: 3, h: 3, d: 1 }, GLASS);
  door(ctx, [0, 0, FRONT], "front", "waxed_oxidized_copper_door");
  ctx.set(0, 2, FRONT, RIB);
  porthole(ctx, [0, 7, FRONT], "front");
  for (const side of [-1, 1]) {
    ctx.fill({ x: side * 3, y: 0, z: FRONT + 1, w: 1, h: 1, d: 1 }, BASE);
    lantern(ctx, [side * 3, 1, FRONT + 1], false);
  }
}

function inside(ctx: BuildContext): void {
  for (const side of [-1, 1]) {
    bed(ctx, { x: side < 0 ? -5 : 4, z: -8, w: 2, d: 7 }, [
      "fern",
      "azalea",
      "blue_orchid",
      "fern",
    ]);
    bed(ctx, { x: side < 0 ? -5 : 4, z: 1, w: 2, d: 6 }, [
      "fern",
      "red_tulip",
      "flowering_azalea",
      "allium",
    ]);
  }
  // The gardener's bench under the front arch, and a chest behind the tree.
  ctx.set(-3, 0, 7, "crafting_table");
  ctx.set(-3, 1, 7, "potted_blue_orchid");
  ctx.set(3, 0, 7, "composter[level=5]");
  ctx.set(-2, 0, -9, "chest[facing=south,type=single]");
  ctx.set(2, 0, -9, "cauldron");
  for (const z of [5, -3]) {
    beam(ctx, [0, 9, z], [0, 7, z], "waxed_oxidized_copper_chain");
    lantern(ctx, [0, 6, z], true);
  }
}

export function vaultHouse(ctx: BuildContext): void {
  mossFloor(ctx, [-HALF, 0, BACK, HALF, 0, FRONT + 1], "stone_bricks");
  house(ctx);
  entrance(ctx);
  inside(ctx);
  breakGlass(ctx, [-HALF, 2, BACK, HALF, 11, FRONT], [1, 9, -5], 7);
  ctx.fill({ x: -1, y: 10, z: -7, w: 4, h: 2, d: 4 }, ctx.AIR);
  jungleTree(ctx, [0, -6], 13, 5);
  clump(ctx, [7, 1, -3], [3, 2.4], true);
  clump(ctx, [-7, 0, 4], [2.6, 1.8], true);
  ctx.set(7, 0, -3, "jungle_wood");
  ctx.set(-7, 0, 4, "jungle_wood");
  prune(ctx, [-11, 0, -11, 11, 16, 11]);
  sprouts(ctx, [-HALF, 0, BACK, HALF, 0, FRONT]);
  vines(ctx, [-9, 1, -11, 9, 12, 10], 0.46);
}
