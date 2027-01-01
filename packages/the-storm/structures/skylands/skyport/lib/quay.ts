/** The quay, its corbelled sea wall, and the two cantilevered piers. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  cellsIn,
  fitSolid,
} from "@shepherdjerred/mc-build/components/solids/index.ts";
import { brace, strut, swag } from "./kit.ts";
import { empty, inward, type Style } from "./style.ts";

/** Seaward edge of the quay per column: a bastion at each pier root. */
function edge(x: number): number {
  if (x >= -3 && x <= 9) return 3;
  if (x >= -20 && x <= -12) return 2;
  return 1;
}

export function onQuay(x: number, z: number): boolean {
  const ax = Math.abs(x);
  if (ax > 23 || z < -27 || z > edge(x)) return false;
  const back = ax > 20 ? -27 + (ax - 20) * 2 : -27;
  const front = ax > 21 ? 1 - (ax - 21) : 9;
  return z >= back && z <= front;
}

const LAMPS = [
  [-9, 1],
  [12, 1],
  [21, 0],
  [-22, 0],
] as const;

/** Whether any neighbour of a quay cell is off the quay. */
function isRim(x: number, z: number): boolean {
  return (
    !onQuay(x + 1, z) ||
    !onQuay(x - 1, z) ||
    !onQuay(x, z + 1) ||
    !onQuay(x, z - 1)
  );
}

export function quay(ctx: BuildContext, s: Style): void {
  for (const [x, , z] of cellsIn([-23, 0, -27, 23, 0, 3])) {
    if (!onQuay(x, z)) continue;
    for (let y = -2; y >= -12; y -= 1) seaWall(ctx, s, [x, y, z]);
    ctx.set(x, -1, z, isRim(x, z) ? "polished_andesite" : paving(ctx, x, z));
  }
  // Sea-wall buttresses, in pairs beside each pier and along the blank runs.
  for (const x of [-22, -11, -7, 12, 17, 22]) buttress(ctx, s, x);
  chainRail(ctx);
  for (const [x, z] of LAMPS) lampPost(ctx, s, [x, z], x > 0 ? -1 : 1);
}

/** One cell of the sea wall, which steps back under itself two courses at a time. */
function seaWall(
  ctx: BuildContext,
  s: Style,
  [x, y, z]: readonly [number, number, number],
): void {
  const out = edge(x) - z;
  const setback = Math.max(0, Math.floor((-y - 2) / 2));
  const shelf = y >= -4 && z <= -1;
  const notch = z > -5 && y % 2 === 0 && out === setback - 1;
  const inRock = y < -5 && z < -5;
  if (notch || inRock || (!shelf && out < setback)) return;
  const corbel = out === setback && y % 2 !== 0 && y < -2;
  ctx.set(x, y, z, corbel ? corbelStair(ctx, s) : s.stone);
}

function corbelStair(ctx: BuildContext, s: Style): string {
  return ctx.mat.stairs(s.stoneStairs, { ascend: "back", half: "top" });
}

function buttress(ctx: BuildContext, s: Style, x: number): void {
  const z0 = Math.abs(x) === 22 ? 1 : 2;
  for (let y = -2; y >= -11; y -= 1) {
    const z = z0 - Math.floor((-y - 2) / 3);
    for (let d = z; d >= z - 2; d -= 1) ctx.set(x, y, d, s.masonry);
    if ((-y - 2) % 3 === 2) ctx.set(x, y, z, corbelStair(ctx, s));
  }
  ctx.set(x, -1, z0, "chiseled_tuff_bricks");
  ctx.set(x, 0, z0, "polished_andesite");
  ctx.set(x, 1, z0, "stone_brick_wall");
}

/** Chains between short stone bollards keep walkers off the edge. */
function chainRail(ctx: BuildContext): void {
  for (let x = -22; x <= 22; x += 1) {
    const z = edge(x);
    const pierRoot = (x >= -18 && x <= -14) || (x >= 0 && x <= 6);
    if (pierRoot || !empty(ctx, x, 0, z) || !onQuay(x, z)) continue;
    const bollard = x % 3 === 0 || [-20, -12, -3, 9, -19, -13].includes(x);
    ctx.set(
      x,
      0,
      z,
      bollard ? "stone_brick_wall" : ctx.mat.axis("iron_chain", "x"),
    );
  }
}

/** Compass rose in the market square and a pale way from the pier to the gate. */
function paving(ctx: BuildContext, x: number, z: number): string {
  const dx = Math.abs(x + 13);
  const dz = Math.abs(z + 7);
  if (Math.hypot(dx, dz) < 4.6) return compass(dx, dz);
  if (x >= 1 && x <= 5 && z > -13)
    return x === 1 || x === 5 ? "polished_tuff" : way(ctx, x, z);
  const n = ctx.noise(x, z, { scale: 4, salt: 11 });
  if (n > 0.64) return "andesite";
  if (n < 0.34) return "tuff_bricks";
  return "stone_bricks";
}

function compass(dx: number, dz: number): string {
  if (dx + dz === 0) return "waxed_chiseled_copper";
  if (dx === 0 || dz === 0) return "calcite";
  if (dx === dz && dx < 3) return "waxed_cut_copper";
  return Math.hypot(dx, dz) > 3.6 ? "polished_tuff" : "tuff_bricks";
}

function way(ctx: BuildContext, x: number, z: number): string {
  return ctx.noise(x, z, { scale: 3, salt: 12 }) > 0.6
    ? "stone_bricks"
    : "polished_andesite";
}

/** A spruce davit holding a copper lantern out over the walk. */
export function lampPost(
  ctx: BuildContext,
  s: Style,
  [x, z]: readonly [x: number, z: number],
  arm: number,
): void {
  ctx.set(x, 0, z, "polished_andesite");
  for (let y = 1; y <= 5; y += 1) ctx.set(x, y, z, "spruce_fence");
  ctx.set(x, 6, z, "waxed_cut_copper_slab");
  ctx.set(x + arm, 5, z, "spruce_fence");
  ctx.set(x + arm, 4, z, ctx.mat.axis(s.copper.chain, "y"));
  s.hang(x + arm, 3, z);
}

type Pier = {
  x0: number;
  x1: number;
  end: number;
  head: { x0: number; x1: number; z0: number };
  /** Struts as [foot z, foot y, top z]. */
  struts: readonly (readonly [number, number, number])[];
  /** Open stretches in the chain rail: [side, z0, z1]. */
  gaps: readonly (readonly ["left" | "right", number, number])[];
};

function onPier(p: Pier, x: number, z: number): boolean {
  if (z < 1 || z > p.end) return false;
  return z >= p.head.z0
    ? x >= p.head.x0 && x <= p.head.x1
    : x >= p.x0 && x <= p.x1;
}

function pier(ctx: BuildContext, s: Style, p: Pier): void {
  deck(ctx, s, p);
  joists(ctx, s, p);
  trusses(ctx, s, p);
  for (const shoe of p.struts) footing(ctx, s, p, shoe);
  railing(ctx, s, p);
}

function deck(ctx: BuildContext, s: Style, p: Pier): void {
  const { mat } = ctx;
  const board = (x: number, z: number): string => {
    if (!onPier(p, x - 1, z) || !onPier(p, x + 1, z))
      return mat.axis(s.beam, "z");
    if (z === p.end || z === p.head.z0) return mat.axis(s.beam, "x");
    return ctx.noise(x * 3, z, { scale: 2, salt: 21 }) > 0.7
      ? "dark_oak_planks"
      : "spruce_planks";
  };
  for (const [x, y, z] of cellsIn([p.head.x0, -1, 1, p.head.x1, -1, p.end]))
    if (onPier(p, x, z)) ctx.set(x, y, z, board(x, z));
}

/** Joists under the deck and cross beams whose ends stick out past it. */
function joists(ctx: BuildContext, s: Style, p: Pier): void {
  const { mat } = ctx;
  const mid = (p.x0 + p.x1) / 2;
  for (let z = 1; z <= p.end - 1; z += 1)
    for (const x of [p.x0, mid, p.x1])
      ctx.set(x, -2, z, mat.axis(s.frame, "z"));
  for (let z = 4; z <= p.end - 1; z += 4) {
    const { x0, x1 } = z >= p.head.z0 ? p.head : p;
    for (let x = x0 - 1; x <= x1 + 1; x += 1)
      ctx.set(x, -2, z, mat.axis(s.frame, "x"));
  }
}

type Strut = Pier["struts"][number];

/** Height of a strut at `z`, on its way up to the joists. */
function strutHeight([footZ, footY, topZ]: Strut, z: number): number {
  return Math.round(footY + ((-2 - footY) * (z - footZ)) / (topZ - footZ));
}

/** Two planes of struts going back into the cliff, tied across and trussed. */
function trusses(ctx: BuildContext, s: Style, p: Pier): void {
  const kit = { ...s.oak, full: ctx.mat.block("dark_oak_wood") };
  for (const x of [p.x0, p.x1])
    for (const [footZ, footY, topZ] of p.struts)
      strut(ctx, {
        x,
        from: [footZ + 0.5, footY],
        to: [topZ + 0.5, -2],
        kit,
        radius: 1,
      });
  const outer = p.struts.at(-1);
  if (outer === undefined) return;
  for (let z = 4; z < outer[2] - 2; z += 4)
    crossFrame(ctx, s, p, { z, y: strutHeight(outer, z) });
}

/** Posts from strut to deck, a tie between the planes, and braces where deep. */
function crossFrame(
  ctx: BuildContext,
  s: Style,
  p: Pier,
  { z, y }: { z: number; y: number },
): void {
  const { mat } = ctx;
  for (const x of [p.x0, p.x1]) {
    for (let v = y + 1; v < -2; v += 1)
      if (empty(ctx, x, v, z)) ctx.set(x, v, z, mat.axis(s.beam, "y"));
    ctx.set(x, y, z, "waxed_weathered_cut_copper");
  }
  for (let x = p.x0 + 1; x < p.x1; x += 1)
    ctx.set(x, y, z, mat.axis(s.frame, "x"));
  const kit = { ...s.spruce, full: mat.axis(s.beam, "x") };
  const left = p.x0 + 1;
  if (y < -7)
    brace(ctx, { z, from: [left, y + 1], to: [p.x1, -2], kit, radius: 0.6 });
  if (y < -11)
    brace(ctx, { z, from: [left, -2], to: [p.x1, y + 1], kit, radius: 0.6 });
}

/** Masonry shoe where a pair of struts enters the rock. */
function footing(ctx: BuildContext, s: Style, p: Pier, [fz, fy]: Strut): void {
  fitSolid(ctx, {
    bounds: [p.x0 - 1, fy - 3, fz - 4, p.x1 + 1, fy + 2, fz + 2],
    inside: (_x, y, z) => z - fz < 1.4 + (y - fy) * 0.45 && z > fz - 4,
    kit: { full: s.stone, stairs: s.stoneStairs, slab: s.stoneSlab },
  });
}

/** Whether a side of the pier is left open at `z` for a gangway or a crane. */
function isGap(p: Pier, side: "left" | "right", z: number): boolean {
  return p.gaps.some(([g, a, b]) => g === side && z >= a && z <= b);
}

/** Mooring posts with a chain rail. */
function railing(ctx: BuildContext, s: Style, p: Pier): void {
  for (let z = 4; z <= p.end; z += 1) {
    const { x0, x1 } = z >= p.head.z0 ? p.head : p;
    const post = z % 4 === 0 || z === p.end || z === p.head.z0;
    const kind = post ? "post" : "z";
    if (!isGap(p, "left", z) && empty(ctx, x0, 0, z))
      rail(ctx, s, [x0, z], kind);
    if (!isGap(p, "right", z) && empty(ctx, x1, 0, z))
      rail(ctx, s, [x1, z], kind);
  }
  for (let x = p.head.x0 + 1; x < p.head.x1; x += 1)
    rail(ctx, s, [x, p.end], (x - p.head.x0) % 4 === 0 ? "post" : "x");
}

/** A copper-capped mooring post, or a chain running along an axis. */
function rail(
  ctx: BuildContext,
  s: Style,
  [x, z]: readonly [number, number],
  kind: "post" | "x" | "z",
): void {
  if (kind === "post") {
    ctx.set(x, 0, z, ctx.mat.axis(s.frame, "y"));
    ctx.set(x, 1, z, "waxed_oxidized_cut_copper_slab");
  } else ctx.set(x, 0, z, ctx.mat.axis("iron_chain", kind));
}

export const MAIN_PIER: Pier = {
  x0: 0,
  x1: 6,
  end: 30,
  head: { x0: -3, x1: 8, z0: 22 },
  struts: [
    [-4, -15, 11],
    [-7, -24, 22],
  ],
  gaps: [["right", 24, 28]],
};

export const CRANE_PIER: Pier = {
  x0: -18,
  x1: -14,
  end: 15,
  head: { x0: -20, x1: -12, z0: 7 },
  struts: [[-4, -16, 10]],
  gaps: [["left", 9, 12]],
};

export function piers(ctx: BuildContext, s: Style): void {
  pier(ctx, s, MAIN_PIER);
  pier(ctx, s, CRANE_PIER);
  gate(ctx, s);
}

/** Twin masts at the pier root; their stay chains carry the outer deck. */
function gate(ctx: BuildContext, s: Style): void {
  mast(ctx, s, { x: -1, inner: 0 });
  mast(ctx, s, { x: 7, inner: 6 });
  crossbeam(ctx, s);
}

/** One gate mast on its plinth; `inner` is the deck edge its stay runs over. */
function mast(
  ctx: BuildContext,
  s: Style,
  { x, inner }: { x: number; inner: number },
): void {
  const { mat } = ctx;
  plinth(ctx, s, x);
  for (let y = 1; y <= 13; y += 1) ctx.set(x, y, 2, mat.axis(s.dark, "y"));
  ctx.set(x, 7, 2, "waxed_cut_copper");
  ctx.set(x, 14, 2, "waxed_cut_copper");
  ctx.set(x, 15, 2, mat.block("waxed_lightning_rod", { facing: "up" }));
  swag(ctx, {
    x: inner,
    from: [3, 12],
    to: [20, 1],
    sag: 2.2,
    chain: s.copper.chain,
  });
  for (let y = 0; y <= 1; y += 1) ctx.set(inner, y, 20, mat.axis(s.frame, "y"));
  ctx.set(inner, 12, 2, mat.axis(s.beam, "x"));
}

/** Stone base of a mast, its top course cut to stairs, clear of the walkway. */
function plinth(ctx: BuildContext, s: Style, mastX: number): void {
  for (const [dx, y, dz] of cellsIn([-1, -1, -1, 1, 1, 1])) {
    const x = mastX + dx;
    const corner = dx !== 0 && dz !== 0;
    const walkway = x >= 1 && x <= 5;
    if (walkway || (y === 1 && corner)) continue;
    const step = y === 1 && dx + dz !== 0;
    ctx.set(
      x,
      y,
      2 + dz,
      step
        ? ctx.mat.stairs(s.stoneStairs, { ascend: inward(dx, dz) })
        : s.masonry,
    );
  }
}

/** The crossbeam curls up at the ends like every Skywright keel. */
function crossbeam(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  for (let x = -3; x <= 9; x += 1) ctx.set(x, 10, 2, mat.axis(s.frame, "x"));
  for (const [x, o] of [
    [-3, -1],
    [9, 1],
  ] as const) {
    ctx.set(x, 11, 2, mat.axis(s.frame, "y"));
    ctx.set(x + o, 11, 2, mat.axis(s.frame, "x"));
    ctx.set(x + o, 12, 2, mat.axis(s.frame, "y"));
    ctx.set(x, 9, 2, mat.axis(s.copper.chain, "y"));
    s.hang(x, 8, 2);
  }
  const cap = mat.stairs("waxed_oxidized_cut_copper_stairs", {
    ascend: "back",
  });
  for (let x = 0; x <= 6; x += 1)
    ctx.set(x, 11, 2, x % 2 === 0 ? cap : "waxed_oxidized_cut_copper");
  const kit = { ...s.spruce, full: mat.axis(s.beam, "y") };
  brace(ctx, { z: 2, from: [0, 6.5], to: [3, 10], kit, radius: 0.7 });
  brace(ctx, { z: 2, from: [7, 6.5], to: [4, 10], kit, radius: 0.7 });
  ctx.set(3, 9, 2, mat.axis(s.copper.chain, "y"));
  ctx.set(
    3,
    8,
    2,
    mat.block("bell", { attachment: "ceiling", facing: "south" }),
  );
}
