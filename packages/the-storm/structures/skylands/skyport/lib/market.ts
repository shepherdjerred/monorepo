/** Stalls round the compass square, the cargo crane, and the clutter of a port. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Dir } from "@shepherdjerred/mc-build/dsl/types.ts";
import {
  cellsIn,
  fitSolid,
} from "@shepherdjerred/mc-build/components/solids/index.ts";
import { brace } from "./kit.ts";
import { lampPost } from "./quay.ts";
import { OPPOSITE, type Style } from "./style.ts";

type Stall = {
  /** Front-left post as the customer sees it. */
  x: number;
  z: number;
  facing: Dir;
  stripe: string;
  goods: readonly string[];
  /** Behind the counter: on the floor, beside that, and on top of the first. */
  store: readonly [under: string, beside: string, onTop: string];
};

const STALL_WIDTH = 5;

/** World x and z of a cell `u` along a stall's front and `v` behind it. */
function stallCell(spec: Stall, u: number, v: number): [number, number] {
  switch (spec.facing) {
    case "front":
      return [spec.x + u, spec.z - v];
    case "back":
      return [spec.x - u, spec.z + v];
    case "right":
      return [spec.x - v, spec.z - u];
    case "left":
      return [spec.x + v, spec.z + u];
  }
}

/** Sets a cell of a stall by its place along the front, behind it, and up. */
type Put = (u: number, v: number, y: number, state: string) => void;

function stall(ctx: BuildContext, s: Style, spec: Stall): void {
  const put: Put = (u, v, y, state) => {
    const [x, z] = stallCell(spec, u, v);
    ctx.set(x, y, z, state);
  };
  for (const u of [0, STALL_WIDTH - 1])
    for (const v of [0, 2])
      for (let y = 0; y < 4; y += 1)
        put(u, v, y, y === 0 ? "spruce_log[axis=y]" : "spruce_fence");
  canopy(ctx, put, spec);
  wares(ctx, put, spec);
  put(2, 1, 3, ctx.mat.block(s.lamp, { hanging: "true" }));
}

/** Striped copper and quartz roof, one cell past the posts all round. */
function canopy(ctx: BuildContext, put: Put, spec: Stall): void {
  const { mat } = ctx;
  for (let u = -1; u <= STALL_WIDTH; u += 1) {
    const stripe = u % 2 === 0 ? "smooth_quartz" : spec.stripe;
    const front = mat.stairs(`${stripe}_stairs`, {
      ascend: OPPOSITE[spec.facing],
    });
    const back = mat.stairs(`${stripe}_stairs`, { ascend: spec.facing });
    put(u, -1, 3, front);
    put(u, 0, 4, front);
    put(u, 1, 5, mat.block(`${stripe}_slab`, { type: "bottom" }));
    put(u, 1, 4, mat.block(`${stripe}_slab`, { type: "top" }));
    put(u, 2, 4, back);
    put(u, 3, 3, back);
  }
}

/** Goods on the counter and stores behind it. */
function wares(ctx: BuildContext, put: Put, spec: Stall): void {
  const { mat } = ctx;
  const counter = mat.block("spruce_stairs", {
    facing: mat.facing(OPPOSITE[spec.facing]),
    half: "top",
  });
  for (let u = 1; u < STALL_WIDTH - 1; u += 1) {
    put(u, 0, 0, counter);
    const good = spec.goods[u - 1];
    if (good !== undefined) put(u, 0, 1, mat.block(good));
  }
  const [under, beside, onTop] = spec.store;
  put(1, 2, 0, under.startsWith("barrel") ? under : mat.block(under));
  put(2, 2, 0, mat.block(beside));
  put(1, 2, 1, mat.block(onTop));
}

export function market(ctx: BuildContext, s: Style): void {
  const teal = "waxed_oxidized_cut_copper";
  const rust = "waxed_cut_copper";
  // U-shaped round the compass: two with their backs to the west, two to the drop.
  stall(ctx, s, {
    x: -20,
    z: -7,
    facing: "right",
    stripe: rust,
    goods: ["melon", "pumpkin", "hay_block"],
    store: ["barrel", "composter", "hay_block"],
  });
  stall(ctx, s, {
    x: -7,
    z: -4,
    facing: "back",
    stripe: teal,
    goods: ["decorated_pot", "potted_azalea_bush", "decorated_pot"],
    store: ["barrel", "crafting_table", "potted_fern"],
  });
  stall(ctx, s, {
    x: -7,
    z: -11,
    facing: "left",
    stripe: rust,
    goods: ["cake", "potted_red_tulip", "barrel"],
    store: ["smoker", "barrel", "flower_pot"],
  });
  stall(ctx, s, {
    x: 20,
    z: -6,
    facing: "left",
    stripe: teal,
    goods: ["iron_chain", "anvil", "lantern"],
    store: ["barrel", "barrel", "barrel"],
  });
}

/** The crane's mast, and the column its fall hangs in. */
const CRANE = { x: -16, z: 11, head: -26 };

export function crane(ctx: BuildContext, s: Style): void {
  craneMast(ctx, s);
  jib(ctx, s);
  netted(ctx, s);
  // Winch.
  const { x, z } = CRANE;
  ctx.set(x - 1, 2, z + 1, ctx.mat.axis(s.frame, "x"));
  ctx.set(x, 2, z + 1, ctx.mat.axis(s.frame, "x"));
  ctx.set(
    x + 1,
    2,
    z + 1,
    ctx.mat.block("grindstone", { face: "wall", facing: "east" }),
  );
  lampPost(ctx, s, [-19, 14], 1);
}

/** Turntable and mast. */
function craneMast(ctx: BuildContext, s: Style): void {
  const { x: cx, z: cz } = CRANE;
  fitSolid(ctx, {
    bounds: [cx - 2, 0, cz - 2, cx + 2, 1, cz + 2],
    inside: (x, y, z) =>
      Math.hypot(x - cx - 0.5, z - cz - 0.5) < 2.5 - (y > 1 ? 0.9 : 0),
    kit: { full: s.masonry, stairs: s.stoneStairs, slab: s.stoneSlab },
  });
  for (let y = 1; y <= 13; y += 1)
    ctx.set(cx, y, cz, ctx.mat.axis(s.dark, "y"));
  ctx.set(cx, 2, cz, "waxed_cut_copper");
  ctx.set(cx, 8, cz, "waxed_cut_copper");
}

/** A jib that reaches west over the drop, stayed and counterweighted. */
function jib(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  const { x: cx, z: cz, head } = CRANE;
  const kit = { ...s.spruce, full: mat.axis(s.beam, "x") };
  brace(ctx, { z: cz, from: [cx + 1, 4], to: [head, 14.5], kit, radius: 0.85 });
  brace(ctx, { z: cz, from: [cx, 13], to: [cx + 5, 8.5], kit, radius: 0.7 });
  for (let x = head + 1; x < cx; x += 1)
    ctx.set(x, 14, cz, mat.axis("iron_chain", "x"));
  ctx.set(cx, 14, cz, "waxed_cut_copper");
  ctx.set(cx, 15, cz, mat.block("waxed_lightning_rod", { facing: "up" }));
  for (let x = cx + 1; x <= cx + 5; x += 1)
    ctx.set(x, 8, cz, mat.axis(s.frame, "x"));
  for (const [x, y, z] of cellsIn([cx + 4, 6, cz - 1, cx + 5, 7, cz + 1]))
    ctx.set(x, y, z, s.masonry);
  // Head sheave and fall.
  ctx.set(head, 14, cz, "waxed_cut_copper");
  ctx.set(head, 13, cz, "waxed_cut_copper");
  for (let y = 12; y >= 5; y -= 1)
    ctx.set(head, y, cz, mat.axis("iron_chain", "y"));
}

/** The load on the hook: a netted crate. */
function netted(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  const { z: cz, head } = CRANE;
  const packing = (x: number, y: number, z: number): string => {
    if (y === 1) return mat.axis(s.beam, "x");
    if ((x + z + y) % 3 === 0) return "barrel[facing=up]";
    const corner = x !== head && z !== cz;
    return corner ? mat.axis(s.beam, "y") : "spruce_planks";
  };
  for (const [x, y, z] of cellsIn([head - 1, 1, cz - 1, head + 1, 3, cz + 1]))
    ctx.set(x, y, z, packing(x, y, z));
  ctx.set(head, 4, cz, mat.axis(s.frame, "y"));
  for (const [dx, dz, ascend] of [
    [-1, 0, "right"],
    [1, 0, "left"],
    [0, -1, "front"],
    [0, 1, "back"],
  ] as const)
    ctx.set(head + dx, 4, cz + dz, mat.stairs("spruce_stairs", { ascend }));
}

/** A cubic crate; from three blocks up it has a frame round plank panels. */
function crate(
  ctx: BuildContext,
  [x, y, z]: readonly [x: number, y: number, z: number],
  size: number,
): void {
  const last = size - 1;
  const atEnd = (v: number): boolean => v === 0 || v === last;
  for (const [i, j, k] of cellsIn([0, 0, 0, last, last, last])) {
    const panel = size > 2 && [i, j, k].filter((v) => atEnd(v)).length < 2;
    const axis = atEnd(j) ? "x" : "y";
    ctx.set(
      x + i,
      y + j,
      z + k,
      panel ? "spruce_planks" : ctx.mat.axis("stripped_spruce_log", axis),
    );
  }
}

export function clutter(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  crate(ctx, [15, 0, -1], 2);
  crate(ctx, [17, 0, -1], 1);
  crate(ctx, [-20, 0, -3], 3);
  crate(ctx, [-17, 0, -2], 2);
  for (const [x, y, z, facing] of [
    [14, 0, 0, "up"],
    [14, 0, -1, "west"],
    [15, 2, -1, "up"],
    [-17, 2, -2, "up"],
    [-20, 0, 0, "east"],
    [7, 0, -20, "up"],
    [7, 0, -21, "west"],
    [7, 1, -21, "up"],
    [-19, 0, -11, "up"],
    [-20, 0, -11, "east"],
    [-13, 0, 9, "up"],
    [-13, 0, 10, "west"],
    [-13, 1, 10, "up"],
    [-13, 0, 13, "up"],
    [7, 0, 23, "up"],
    [-2, 0, 23, "up"],
    [-2, 0, 24, "east"],
  ] as const)
    ctx.set(x, y, z, mat.block("barrel", { facing }));
  for (const [x, z] of [
    [0, 8],
    [6, 14],
    [0, 20],
  ] as const)
    ctx.set(x, 0, z, mat.axis(s.frame, "y"));
  lampPost(ctx, s, [0, 8], 1);
  lampPost(ctx, s, [6, 16], -1);
  shelter(ctx, s);
  // Planters by the hall and yard.
  planter(ctx, [-18, -12], "flowering_azalea");
  planter(ctx, [-4, -13], "azalea");
  planter(ctx, [7, -14], "flowering_azalea");
  planter(ctx, [3, -26], "azalea");
  lampPost(ctx, s, [7, -25], -1);
  lampPost(ctx, s, [7, -7], -1);
  lampPost(ctx, s, [0, -9], 1);
  for (const x of [-16, -10, -5]) s.stand(x, 0, -27);
}

/** A bush in a box of trapdoors, on the sides that are free. */
function planter(
  ctx: BuildContext,
  [x, z]: readonly [x: number, z: number],
  plant: string,
): void {
  ctx.set(x, 0, z, "rooted_dirt");
  ctx.set(x, 1, z, plant);
  for (const [dx, dz, facing] of [
    [1, 0, "east"],
    [-1, 0, "west"],
    [0, 1, "south"],
    [0, -1, "north"],
  ] as const)
    if (ctx.get(x + dx, 0, z + dz) === ctx.KEEP)
      ctx.set(
        x + dx,
        0,
        z + dz,
        ctx.mat.block("spruce_trapdoor", {
          facing,
          open: "true",
          half: "bottom",
        }),
      );
}

/** A little waiting shelter at the pier head, roofed like everything else. */
function shelter(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  for (const x of [-2, 1])
    for (const z of [25, 29])
      for (let y = 0; y <= 3; y += 1) ctx.set(x, y, z, mat.axis(s.beam, "y"));
  for (let z = 24; z <= 30; z += 1) {
    for (const [x, y, ascend] of [
      [-3, 3, "right"],
      [-2, 4, "right"],
      [1, 4, "left"],
      [2, 3, "left"],
    ] as const)
      ctx.set(
        x,
        y,
        z,
        mat.stairs("waxed_oxidized_cut_copper_stairs", { ascend }),
      );
    for (const x of [-1, 0]) {
      ctx.set(x, 5, z, "waxed_oxidized_cut_copper_slab");
      ctx.set(x, 4, z, "waxed_oxidized_cut_copper_slab[type=top]");
    }
  }
  for (let z = 26; z <= 28; z += 1)
    ctx.set(-2, 0, z, mat.stairs("spruce_stairs", { ascend: "left" }));
  s.hang(-1, 3, 27);
}
