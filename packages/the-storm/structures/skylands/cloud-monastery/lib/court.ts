/** Gatehouse, court wall and garden on the top terrace. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  beam,
  lantern,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { flank, flight } from "./ground.ts";
import {
  BEAM,
  BLUE,
  floor,
  lancet,
  open,
  plaster,
  steepRoof,
  stow,
  walls,
  type Plan,
  type Spot,
} from "./look.ts";

/** A high white wall round the back of the court, capped with slate. */
export function courtWall(ctx: BuildContext, plan: Plan, high: number): void {
  const white = plaster(ctx);
  for (const [x, , z] of cellsIn([plan.x0, 0, plan.z0, plan.x1, 0, plan.z1])) {
    const wall = x === plan.x0 || x === plan.x1 || z === plan.z0;
    if (!wall || !open(ctx, [x, 0, z])) continue;
    const pier = z === plan.z0 && (x + 100) % 6 === 0;
    const top = pier ? high + 1 : high;
    ctx.fill({ x, y: 0, z, w: 1, h: top, d: 1 }, white);
    ctx.set(x, 0, z, "polished_andesite");
    ctx.set(x, top, z, "deepslate_tile_slab[type=bottom]");
  }
}

/** A blue frame three wide, narrowing to one at its top. */
function arch(ctx: BuildContext, middle: number, z: number): void {
  for (const [dx, y] of cellsIn([-2, 0, 0, 2, 4, 0])) {
    const frame = Math.abs(dx) === 2 || y === 4 || (y === 3 && dx !== 0);
    ctx.set(middle + dx, y, z, frame ? BLUE : ctx.AIR);
  }
}

/** The gatehouse: an arch through it, and the porter's room above. */
export function gatehouse(ctx: BuildContext, x: number, z: number): void {
  const plan: Plan = { x0: x, x1: x + 8, z0: z, z1: z + 6 };
  const middle = x + 4;
  walls(ctx, plan, [0, 9]);
  floor(ctx, plan, -1, "polished_deepslate");
  floor(
    ctx,
    { x0: x + 1, x1: x + 7, z0: z + 1, z1: z + 5 },
    4,
    "spruce_planks",
  );
  steepRoof(ctx, plan, 10, 9);
  for (const gz of [plan.z0, plan.z1]) arch(ctx, middle, gz);
  for (const dx of [-3, 3])
    for (const gz of [plan.z0, plan.z1]) {
      const out = gz === plan.z0 ? -1 : 1;
      for (let y = 0; y < 9; y += 1)
        stow(ctx, [middle + dx, y, gz + out], "white_concrete");
    }
  for (const dx of [-1, 1]) {
    lancet(ctx, [middle + dx, 6, plan.z1], 2, "front");
    lancet(ctx, [middle + dx, 6, plan.z0], 2, "back");
  }
  // Benches for those who waited.
  for (const gz of [z + 2, z + 3, z + 4])
    ctx.set(x + 7, 0, gz, ctx.mat.stairs("spruce_stairs", { ascend: "right" }));
  lantern(ctx, [middle, 3, z + 3], true);
  porter(ctx, [x + 1, 5, z + 1]);
  porterStair(ctx, x + 9, z + 3);
}

/** A stair up the gatehouse's right side to the porter's door. */
function porterStair(ctx: BuildContext, x: number, z: number): void {
  const white = plaster(ctx);
  ctx.fill({ x, y: 0, z, w: 2, h: 5, d: 2 }, white);
  for (const cz of [z, z + 1]) {
    ctx.fill({ x: x - 1, y: 5, z: cz, w: 3, h: 3, d: 1 }, ctx.AIR);
    flank(ctx, [x + 2, 0, cz], 5);
  }
  for (const cx of [x, x + 1, x + 2]) flank(ctx, [cx, 0, z - 1], 5);
  flight(
    ctx,
    { from: [x, 5, z + 2], down: "front", steps: 5, wide: 2, sides: "right" },
    "polished_andesite_stairs",
  );
  for (let i = 0; i < 5; i += 1)
    ctx.fill({ x, y: 0, z: z + 2 + i, w: 2, h: 4 - i, d: 1 }, white);
}

function porter(ctx: BuildContext, [x, y, z]: Spot): void {
  ctx.set(x + 6, y, z, "light_gray_bed[part=head,facing=north]");
  ctx.set(x + 6, y, z + 1, "light_gray_bed[part=foot,facing=north]");
  ctx.set(x + 6, y, z + 4, "barrel[facing=west]");
  ctx.set(x + 6, y + 1, z + 4, "candle[candles=2,lit=true]");
  ctx.set(x + 4, y, z + 4, ctx.mat.stairs("spruce_stairs", { ascend: "back" }));
  ctx.set(x, y, z + 4, "bell[attachment=floor,facing=east]");
  beam(ctx, [x, y + 5, z + 2], [x + 6, y + 5, z + 2], BEAM);
  lantern(ctx, [x + 3, y + 4, z + 2], true);
}

/** The garden: pale raked lines, three stones, and the one old cherry. */
export function garden(
  ctx: BuildContext,
  at: Plan,
  tree: readonly [number, number],
): void {
  for (const [x, , z] of cellsIn([at.x0, 0, at.z0, at.x1, 0, at.z1])) {
    const rim = x === at.x0 || x === at.x1 || z === at.z0 || z === at.z1;
    const swirl = Math.round(Math.hypot(x - tree[0], z - tree[1]));
    const raked = swirl % 2 === 0 ? "calcite" : "polished_diorite";
    ctx.set(x, -1, z, rim ? "deepslate_tiles" : raked);
  }
  const [tx, tz] = tree;
  for (const [dx, , dz] of cellsIn([-1, 0, -1, 1, 0, 1]))
    ctx.set(tx + dx, -1, tz + dz, "moss_block");
  cherry(ctx, tx, tz);
  for (const [dx, dz, high] of [
    [4, 1, 2],
    [5, 1, 1],
    [4, 2, 1],
    [-4, 2, 1],
  ] as const)
    for (let y = 0; y < high; y += 1)
      stow(ctx, [tx + dx, y, tz + dz], "andesite");
}

/** A leaning trunk and three flat clouds of blossom. */
function cherry(ctx: BuildContext, x: number, z: number): void {
  const limb = "cherry_wood";
  beam(ctx, [x, 0, z], [x, 2, z], limb);
  beam(ctx, [x, 3, z], [x + 2, 5, z], limb);
  beam(ctx, [x, 3, z], [x - 2, 6, z - 1], limb);
  beam(ctx, [x + 1, 4, z], [x + 1, 6, z + 2], limb);
  for (const [cx, cy, cz, r] of [
    [x + 3, 6, z, 2.7],
    [x - 2, 7, z - 1, 3],
    [x + 1, 7, z + 2, 2.4],
  ] as const)
    for (const [dx, dy, dz] of cellsIn([-3, 0, -3, 3, 1, 3])) {
      const rough = ctx.noise(cx + dx, cz + dz, { scale: 2, salt: 7 }) * 0.9;
      if (Math.hypot(dx, dz) + dy * 1.2 < r + 0.5 - rough)
        stow(
          ctx,
          [cx + dx, cy + dy, cz + dz],
          "cherry_leaves[persistent=true]",
        );
    }
}

/** A post with a lantern under its arm. */
export function lampPost(
  ctx: BuildContext,
  [x, y, z]: Spot,
  arm: number,
): void {
  for (let v = 0; v < 4; v += 1) ctx.set(x, y + v, z, `${BEAM}[axis=y]`);
  ctx.set(x, y + 4, z, "deepslate_tile_slab[type=bottom]");
  ctx.set(x + arm, y + 3, z, `${BEAM}[axis=x]`);
  lantern(ctx, [x + arm, y + 2, z], true);
}
