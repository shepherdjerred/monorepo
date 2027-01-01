/** The Skywright's yard: an open trading counter with a skiff on the stocks behind. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  cellsIn,
  fitSolid,
  type Kit,
} from "@shepherdjerred/mc-build/components/solids/index.ts";
import { brace, hullRoof, porthole, wood } from "./kit.ts";
import type { Style } from "./style.ts";

const X0 = 8;
const X1 = 22;
const MID = 15;
const BACK = -26;
const FRONT = -9;
const EAVE = 6;

/** Posts along the side walls; the walls stop short and the front stays open. */
const POSTS = [-26, -22, -18, -14, -9];
const WALL_END = -14;

export function yard(ctx: BuildContext, s: Style): void {
  floor(ctx, s);
  sideWall(ctx, s, X0);
  sideWall(ctx, s, X1);
  backWall(ctx, s);
  roof(ctx, s);
  for (const z of [FRONT, -15, -21]) truss(ctx, s, z);
  for (const [x, ascend] of [
    [X0 + 1, "left"],
    [X1 - 1, "right"],
  ] as const)
    ctx.set(
      x,
      EAVE - 1,
      FRONT,
      ctx.mat.stairs("spruce_stairs", { ascend, half: "top" }),
    );
  counter(ctx, s);
  awning(ctx);
  skiff(ctx, s);
  workshop(ctx, s);
}

function floor(ctx: BuildContext, s: Style): void {
  const board = (x: number, z: number): string => {
    if (z === FRONT) return ctx.mat.axis(s.beam, "x");
    if (x === X0 || x === X1) return ctx.mat.axis(s.beam, "z");
    const dark = (x + Math.floor(z / 3)) % 5 === 0;
    return dark ? "dark_oak_planks" : "spruce_planks";
  };
  for (const [x, y, z] of cellsIn([X0, -1, BACK, X1, -1, FRONT]))
    ctx.set(x, y, z, board(x, z));
}

/** Side wall: stone dado, plaster, posts proud, a band of openings. */
function sideWall(ctx: BuildContext, s: Style, x: number): void {
  const { mat } = ctx;
  for (const z of POSTS)
    for (let y = -1; y < EAVE; y += 1) ctx.set(x, y, z, mat.axis(s.frame, "y"));
  for (let z = BACK; z <= FRONT; z += 1)
    ctx.set(x, EAVE, z, mat.axis(s.frame, "z"));
  for (let z = BACK; z <= WALL_END; z += 1) sidePanel(ctx, s, x, z);
  const shutter = mat.block("spruce_trapdoor", {
    half: "top",
    open: "false",
    facing: "north",
  });
  for (let z = WALL_END + 1; z < FRONT; z += 1)
    ctx.set(x, EAVE - 1, z, shutter);
}

/** One column of side wall, set a block inside the posts at `x`. */
function sidePanel(ctx: BuildContext, s: Style, x: number, z: number): void {
  const { mat } = ctx;
  const inner = x === X0 ? x + 1 : x - 1;
  const post = POSTS.includes(z);
  for (let y = 0; y < EAVE; y += 1)
    ctx.set(inner, y, z, y < 2 ? s.masonry : s.plaster);
  if (!post || z === BACK) ctx.set(inner, 5, z, mat.axis(s.beam, "z"));
  if (!post)
    ctx.set(
      x,
      0,
      z,
      mat.stairs(s.stoneStairs, { ascend: x === X0 ? "right" : "left" }),
    );
  if (POSTS.includes(z - 2))
    for (let y = 2; y <= 4; y += 1) ctx.set(inner, y, z, s.glass);
}

function backWall(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  for (const x of [8, 12, 18, 22])
    for (let y = -1; y < EAVE; y += 1)
      ctx.set(x, y, BACK, mat.axis(s.frame, "y"));
  for (let x = X0; x <= X1; x += 1)
    ctx.set(x, EAVE, BACK, mat.axis(s.frame, "x"));
  const wall = [X0 + 1, -1, BACK + 1, X1 - 1, EAVE, BACK + 1] as const;
  for (const [x, y, z] of cellsIn(wall))
    ctx.set(x, y, z, y < 2 ? s.masonry : s.plaster);
  for (const x of [10, 14, 16, 20])
    for (let y = 2; y <= 4; y += 1) ctx.set(x, y, BACK + 1, s.glass);
}

/** The upturned-hull roof, with a timbered gable at the back. */
function roof(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  hullRoof(ctx, {
    ridge: "z",
    centre: MID + 0.5,
    span: 9,
    from: BACK - 1,
    to: FRONT + 2,
    y: EAVE,
    rise: 9,
    roof: s.copper.roof,
    rib: s.oak,
    ribsAt: [BACK - 1, -21, -15, FRONT + 2],
    keel: s.frame,
    gables: [BACK + 1],
    gable: s.plaster,
    gableSpan: 7.5,
  });
  porthole(ctx, {
    axis: "z",
    plane: BACK + 1,
    at: MID,
    y: 10,
    radius: 2,
    ring: "waxed_cut_copper",
    glass: s.glass,
  });
  for (const x of [MID - 4, MID + 4])
    for (let y = EAVE + 1; y <= EAVE + 5; y += 1)
      ctx.set(x, y, BACK, mat.axis(s.beam, "y"));
  for (const y of [EAVE + 1, EAVE + 7])
    ctx.set(MID, y, BACK, mat.axis(s.beam, "y"));
}

/** Tie, king post and two struts, left open so the yard shows. */
function truss(ctx: BuildContext, s: Style, z: number): void {
  const { mat } = ctx;
  for (let x = X0; x <= X1; x += 1)
    ctx.set(x, EAVE, z, mat.axis(z === FRONT ? s.frame : s.beam, "x"));
  for (let y = EAVE + 1; y < EAVE + 9; y += 1)
    ctx.set(MID, y, z, mat.axis(s.beam, "y"));
  const kit = { ...s.spruce, full: mat.axis(s.beam, "y") };
  const radius = 0.95;
  const foot = EAVE + 1;
  const head = EAVE + 6;
  brace(ctx, { z, from: [MID - 5, foot], to: [MID, head], kit, radius });
  brace(ctx, { z, from: [MID + 6, foot], to: [MID + 1, head], kit, radius });
}

function counter(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  // Counter: dark front, copper edge, clear in the middle for the trade.
  for (let x = 12; x <= 18; x += 1) {
    const copper = x % 2 === 0;
    ctx.set(
      x,
      0,
      -10,
      copper ? "waxed_oxidized_cut_copper" : mat.axis(s.beam, "y"),
    );
  }
  for (const x of [11, 19]) {
    ctx.set(x, 0, -10, mat.axis(s.dark, "y"));
    ctx.set(x, 0, -11, mat.axis(s.dark, "y"));
    for (let y = 1; y < EAVE; y += 1)
      ctx.set(x, y, -10, mat.axis(s.frame, "y"));
    ctx.set(x, EAVE, -10, mat.axis(s.frame, "y"));
  }
  // Signboard: a copper hull on a dark field, under the truss.
  for (let x = 11; x <= 19; x += 1) ctx.set(x, 5, -9, mat.axis(s.frame, "x"));
  for (const x of [12, 18]) {
    ctx.set(x, 4, -10, mat.axis(s.copper.chain, "y"));
    ctx.set(x, 5, -10, mat.axis(s.beam, "x"));
    s.hang(x, 3, -10);
  }
  for (const [x, colour] of [
    [10, "orange"],
    [20, "orange"],
  ] as const)
    ctx.set(x, 4, -8, mat.block(`${colour}_wall_banner`, { facing: "south" }));
  for (const x of [10, 20]) ctx.set(x, 5, -9, mat.axis(s.frame, "x"));
  for (const x of [10, 20]) ctx.set(x, 4, -9, mat.axis(s.frame, "x"));
}

/** A striped awning marks this as the counter, from the far end of the pier. */
function awning(ctx: BuildContext): void {
  for (let x = 11; x <= 19; x += 1) {
    const stairs =
      x % 2 === 0 ? "smooth_quartz_stairs" : "waxed_cut_copper_stairs";
    ctx.set(x, 5, -8, ctx.mat.stairs(stairs, { ascend: "back" }));
    ctx.set(x, 4, -8, ctx.mat.stairs(stairs, { ascend: "front", half: "top" }));
    ctx.set(x, 4, -7, ctx.mat.stairs(stairs, { ascend: "back" }));
  }
}

/** The skiff's stern and stem planes. */
const SKIFF = { z0: -24, z1: -14 };

/** Half breadth of the skiff at a height; negative above its rail. */
function skiffHalf(z: number, y: number): number {
  const { z0, z1 } = SKIFF;
  const t = (z - (z0 + z1 + 1) / 2) / ((z1 - z0 + 1) / 2);
  const plan = Math.max(0, 1 - Math.abs(t) ** 2.4);
  const sheer = 3.6 + t * t * 1.6;
  const v = Math.max(0, Math.min(1, (y - 1) / sheer));
  return y > 1 + sheer ? -1 : 3.1 * plan * Math.sqrt(v) + 0.3;
}

/** Half-planked skiff: finished to starboard, bare frames to port. */
function skiff(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  const { z0, z1 } = SKIFF;
  // Pale new wood, so the boat stands out from the spruce shed round it.
  const pale = wood(ctx, "birch");
  const planking = (y: number): Kit => {
    if (y >= 5) return { full: s.oak.full };
    return y >= 3 ? { full: pale.full } : pale;
  };
  fitSolid(ctx, {
    bounds: [MID - 4, 1, z0, MID + 4, 7, z1],
    inside: (x, y, z) => {
      const u = Math.abs(x - MID - 0.5);
      const half = skiffHalf(z, y);
      return u < half && (y <= 2.2 || u >= half - 1.1);
    },
    kit: (_x, y) => planking(y),
    keep: (x, y, z) => x >= MID || z % 3 === 0 || y <= 2,
  });
  for (let z = z0; z <= z1; z += 1) ctx.set(MID, 1, z, mat.axis(s.dark, "z"));
  for (let y = 1; y <= 6; y += 1) ctx.set(MID, y, z1, mat.axis(s.dark, "y"));
  for (const z of [-22, -19, -16]) {
    for (const d of [1, 2]) {
      ctx.set(MID - d, 0, z, mat.stairs("spruce_stairs", { ascend: "right" }));
      ctx.set(MID + d, 0, z, mat.stairs("spruce_stairs", { ascend: "left" }));
    }
    ctx.set(MID, 0, z, mat.axis(s.beam, "x"));
  }
}

function workshop(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  ctx.set(10, 0, -24, "crafting_table");
  ctx.set(11, 0, -24, mat.block("smithing_table"));
  ctx.set(10, 0, -23, mat.block("stonecutter", { facing: "east" }));
  ctx.set(10, 0, -19, mat.block("barrel", { facing: "east" }));
  ctx.set(10, 0, -18, mat.block("barrel", { facing: "up" }));
  ctx.set(10, 1, -19, mat.block("barrel", { facing: "up" }));
  ctx.set(
    10,
    0,
    -15,
    mat.block("grindstone", { face: "floor", facing: "east" }),
  );
  for (let z = -23; z <= -17; z += 1) {
    ctx.set(20, 0, z, mat.axis(s.beam, "z"));
    if (z > -23 && z < -18) ctx.set(20, 1, z, mat.axis(s.frame, "z"));
  }
  ctx.set(20, 0, -15, "cartography_table");
  ctx.set(20, 0, -14, mat.block("loom", { facing: "west" }));
  ctx.set(19, 0, -24, "waxed_copper_block");
  ctx.set(20, 0, -24, "waxed_cut_copper");
  ctx.set(20, 1, -24, "waxed_cut_copper_slab");
  for (const z of [-15, -21])
    for (const x of [11, 19]) {
      ctx.set(x, 5, z, mat.axis("iron_chain", "y"));
      s.hang(x, 4, z);
    }
  s.stand(10, 1, -24);
}
