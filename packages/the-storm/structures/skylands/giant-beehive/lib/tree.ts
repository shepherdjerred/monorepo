/** A straw skep as tall as a house, hung in a flowering tree. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  cellsIn,
  fitSolid,
  type Bounds,
} from "@shepherdjerred/mc-build/components/solids/index.ts";
import { roundRoom } from "@shepherdjerred/mc-build/components/skyrooms/index.ts";
import {
  lantern,
  mastLadder,
  porthole,
  type Cell,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { GLOW, HONEY, nest, plate, vat, WAX } from "./wax.ts";

const BARK = "oak_wood";
const TIMBER = "stripped_spruce_log";
/** The hive's middle. */
const Z = 2;
const LOW = 6;
const HIGH = 11;

/** A limb that tapers from `a` to `b`. */
function limb(
  ctx: BuildContext,
  a: Cell,
  b: Cell,
  [ra, rb]: readonly [number, number],
): void {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const;
  const long = d[0] ** 2 + d[1] ** 2 + d[2] ** 2;
  const lo = [0, 1, 2].map((k) =>
    Math.floor(Math.min(a[k] ?? 0, b[k] ?? 0) - ra - 1),
  );
  const hi = [0, 1, 2].map((k) =>
    Math.ceil(Math.max(a[k] ?? 0, b[k] ?? 0) + ra + 1),
  );
  const [x0 = 0, y0 = 0, z0 = 0] = lo;
  const [x1 = 0, y1 = 0, z1 = 0] = hi;
  const bounds: Bounds = [x0, Math.max(0, y0), z0, x1, y1, z1];
  fitSolid(ctx, {
    bounds,
    inside: (x, y, z) => {
      const p = [x - a[0] - 0.5, y - a[1], z - a[2] - 0.5] as const;
      const t = Math.min(
        1,
        Math.max(0, (p[0] * d[0] + p[1] * d[1] + p[2] * d[2]) / long),
      );
      const off = Math.hypot(p[0] - d[0] * t, p[1] - d[1] * t, p[2] - d[2] * t);
      return off < ra + (rb - ra) * t;
    },
    kit: { full: BARK },
  });
}

function canopy(ctx: BuildContext): void {
  const clumps = [
    [0, 19.7, -3, 6.5, 2.7],
    [-5, 18.5, -3, 3.9, 2.6],
    [5, 19, -4, 3.9, 2.6],
    [-3, 19.2, 3, 4.5, 2.4],
    [4, 19.5, 3, 4.2, 2.4],
  ] as const;
  for (const [x, y, z] of cellsIn([-9, 15, -9, 9, 22, 8])) {
    if (ctx.get(x, y, z) !== ctx.KEEP) continue;
    const near = clumps.some(
      ([cx, cy, cz, r, up]) =>
        ((x - cx) / r) ** 2 + ((y - cy) / up) ** 2 + ((z - cz) / r) ** 2 <
        0.75 + ctx.noise(x * 3 + y * 7, z * 3 - y * 5, { scale: 3 }) * 0.5,
    );
    if (!near) continue;
    const bloom = ctx.noise(x * 4 + y, z * 4 - y, { scale: 3, salt: 3 }) > 0.56;
    ctx.set(
      x,
      y,
      z,
      `${bloom ? "flowering_azalea" : "azalea"}_leaves[persistent=true]`,
    );
  }
}

function tree(ctx: BuildContext): void {
  limb(ctx, [0, 0, -6], [0, 10, -6], [2.5, 1.9]);
  limb(ctx, [0, 10, -6], [0, 18, -4], [1.9, 1.5]);
  for (const [x, z] of [
    [-5, -7],
    [5, -6],
    [-3, -3],
    [3, -2],
    [1, -9],
  ] as const)
    limb(ctx, [0, 1.5, -6], [x, 0, z], [1.6, 0.7]);
  limb(ctx, [0, 17, -5], [0, 18.5, Z + 1], [1.5, 1.2]);
  limb(ctx, [0, 14, -6], [-6, 19, -3], [1.2, 0.8]);
  limb(ctx, [0, 15, -5], [6, 19, -4], [1.2, 0.8]);
}

const skep = (v: number): number => {
  const t = (v + 3.5 - 9.8) / 7.3;
  return 5.2 * Math.sqrt(Math.max(0.05, 1 - t * t));
};

function hive(ctx: BuildContext): void {
  roundRoom(ctx, { x: 0, y: 3, z: Z, h: 14 }, skep, {
    wall: (_x, y) => (y % 3 === 1 ? WAX : "hay_block[axis=y]"),
    floor: WAX,
  });
  for (const [x, y, z] of cellsIn([-5, 3, Z - 5, 5, HIGH, Z + 5])) {
    const floor = y === HIGH ? "stripped_oak_log[axis=z]" : WAX;
    const solid = y <= LOW || y === HIGH;
    if (solid && ctx.get(x, y, z) === "minecraft:air") ctx.set(x, y, z, floor);
  }
  // The bees' own door, and the window above it.
  porthole(ctx, [0, 9, Z + 5], "front", HONEY);
  ctx.set(0, 9, Z + 4, ctx.AIR);
  for (const x of [-1, 0, 1]) ctx.set(x, 13, Z + 4, HONEY);
}

function wayUp(ctx: BuildContext): void {
  ctx.fill({ x: -1, y: LOW, z: -4, w: 3, h: 1, d: 2 }, "spruce_planks");
  for (const x of [-1, 1]) {
    ctx.fill({ x, y: LOW + 1, z: -4, w: 1, h: 1, d: 2 }, "spruce_fence");
    ctx.set(
      x,
      LOW - 1,
      -4,
      ctx.mat.stairs("spruce_stairs", { ascend: "back", half: "top" }),
    );
  }
  mastLadder(ctx, { x: 0, z: -3, top: LOW, bottom: 0 }, TIMBER);
  ctx.set(0, LOW + 1, -4, "spruce_fence");
  ctx.fill({ x: 0, y: LOW + 1, z: -3, w: 1, h: 2, d: 3 }, ctx.AIR);
  // The comb is cut back below the lip, so the climb is never pinched.
  ctx.fill({ x: -1, y: LOW - 1, z: -2, w: 3, h: 1, d: 1 }, ctx.AIR);
  lantern(ctx, [1, LOW + 2, -4], false);
}

function rooms(ctx: BuildContext): void {
  // Below, the nursery: nests along the wall between plates of comb.
  for (const side of [-1, 1]) {
    plate(ctx, { x: side * 3, y: LOW + 1, z: Z - 1, w: 1, h: 3, d: 3 });
    nest(ctx, [side * 2, LOW + 1, Z + 3], "back");
    nest(ctx, [side * 2, LOW + 2, Z + 3], "back");
  }
  ctx.set(0, LOW, Z, GLOW);
  mastLadder(ctx, { x: 2, z: Z - 1, top: HIGH, bottom: LOW + 1 }, TIMBER);
  // Above, the honey store.
  vat(ctx, [-1, HIGH + 1, Z]);
  ctx.set(-2, HIGH + 1, Z + 3, "barrel[facing=up]");
  ctx.set(-1, HIGH + 1, Z + 3, "barrel[facing=up]");
  nest(ctx, [1, HIGH + 1, Z + 3], "back");
  ctx.set(3, HIGH + 1, Z + 1, "spruce_stairs[facing=east]");
}

export function treeHive(ctx: BuildContext): void {
  tree(ctx);
  hive(ctx);
  wayUp(ctx);
  rooms(ctx);
  canopy(ctx);
  // A keeper's bench below, with the smoker still on it.
  ctx.set(5, 0, 3, "crafting_table");
  ctx.set(6, 0, 3, "beehive[facing=west,honey_level=0]");
  ctx.set(5, 1, 3, "potted_dandelion");
  for (const [x, z, plant] of [
    [-5, 4, "cornflower"],
    [-6, 3, "allium"],
    [-4, 6, "oxeye_daisy"],
  ] as const) {
    ctx.fill({ x, y: -4, z, w: 1, h: 4, d: 1 }, "packed_mud");
    ctx.set(x, 0, z, `potted_${plant}`);
  }
}
