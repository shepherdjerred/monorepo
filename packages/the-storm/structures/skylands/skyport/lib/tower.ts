/** The beacon tower that rises from the harbour hall's east end. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import { gallery } from "./gallery.ts";
import { copperDoor } from "./kit.ts";
import {
  CX,
  CZ,
  GALLERY,
  inWell,
  octagon,
  octagonCells,
  put,
} from "./octagon.ts";
import { inward, OPPOSITE, type Style } from "./style.ts";

/** Blocks carrying the ground floor; players walk at 2. */
const FLOOR = 1;

export function tower(ctx: BuildContext, s: Style): void {
  base(ctx, s);
  shaft(ctx, s);
  spiralStair(ctx, s);
  newel(ctx, s);
  slits(ctx, s);
  gallery(ctx, s);
  quayDoor(ctx, s);
  rear(ctx, s);
  // Passage to the hall.
  ctx.clear({ x: -8, y: 2, z: CZ, w: 5, h: 3, d: 1 });
  for (let x = -8; x <= -4; x += 1) ctx.set(x, FLOOR, CZ, "spruce_planks");
}

/** Battered stone base, with a stair course where it steps in. */
function base(ctx: BuildContext, s: Style): void {
  for (let y = -4; y <= 7; y += 1)
    for (const [dx, dz] of octagonCells(y <= 5 ? 5 : 4))
      if (y <= FLOOR || !inWell(dx, dz)) put(ctx, [dx, y, dz], s.stone);
  for (const [dx, dz] of octagonCells(5))
    if (!octagon(dx, dz, 4))
      put(
        ctx,
        [dx, 6, dz],
        ctx.mat.stairs(s.stoneStairs, { ascend: inward(dx, dz) }),
      );
}

/** Shaft: plaster panels behind eight posts that stand proud, belted in copper. */
function shaft(ctx: BuildContext, s: Style): void {
  for (const [dx, dz] of octagonCells(5)) {
    if (inWell(dx, dz)) {
      const light = (dx + dz) % 2 === 0;
      put(ctx, [dx, FLOOR, dz], light ? "polished_andesite" : "polished_tuff");
    } else if (octagon(dx, dz, 4))
      for (let y = 8; y < GALLERY; y += 1) put(ctx, [dx, y, dz], s.plaster);
    else frame(ctx, s, [dx, dz]);
  }
}

/** One column of the timber frame, on a stone foot where it is a post. */
function frame(
  ctx: BuildContext,
  s: Style,
  [dx, dz]: readonly [number, number],
): void {
  const [ax, az] = [Math.abs(dx), Math.abs(dz)];
  if (isPost(ax, az)) for (const y of [6, 7]) put(ctx, [dx, y, dz], s.stone);
  for (let y = 8; y < GALLERY; y += 1) {
    const block = frameBlock(ctx, s, [ax, y, az]);
    if (block !== null) put(ctx, [dx, y, dz], block);
  }
}

const isPost = (ax: number, az: number): boolean =>
  Math.max(ax, az) === 5 && Math.min(ax, az) === 2;

/** The timber frame a block outside the plaster: posts, belts and lintels. */
function frameBlock(
  ctx: BuildContext,
  s: Style,
  [ax, y, az]: readonly [number, number, number],
): Material | null {
  if (Math.min(ax, az) > 2) return null;
  if (y === 8 || y === 16) return "waxed_oxidized_cut_copper";
  if (isPost(ax, az)) return ctx.mat.axis(s.frame, "y");
  return y === 15 ? ctx.mat.axis(s.beam, ax === 5 ? "z" : "x") : null;
}

/**
 * The climb, side by side round the well. On each side the treads follow one
 * another along `along`, two blocks wide over `lanes`; every corner between two
 * sides is a landing two blocks deep.
 */
const SIDES = [
  { ascend: "right", along: [-1, 0, 1], lanes: [-3, -2], on: "x" },
  { ascend: "front", along: [-1, 0, 1], lanes: [2, 3], on: "z" },
  { ascend: "left", along: [1, 0, -1], lanes: [2, 3], on: "x" },
  { ascend: "back", along: [1, 0, -1], lanes: [-3, -2], on: "z" },
] as const;
type Side = (typeof SIDES)[number];

/** The two last sides: a short one, then one that comes up inside the lamp room. */
const LAST = [
  { ...SIDES[2], along: [1, 0] },
  { ...SIDES[3], lanes: [-2, -1] },
] as const;

function spiralStair(ctx: BuildContext, s: Style): void {
  let y = FLOOR;
  for (const side of [...SIDES, SIDES[0], SIDES[1], ...LAST]) {
    flight(ctx, side, y);
    y += side.along.length;
    if (y < GALLERY) corner(ctx, side, y);
  }
  // The last landing runs on to the foot of the last flight.
  for (const dz of [2, 3]) put(ctx, [-1, GALLERY - 3, dz], "spruce_planks");
  // Beside it the well is walled up, so there is no gap to fall into.
  for (let level = GALLERY - 3; level < GALLERY; level += 1)
    for (const dz of [-1, 0, 1]) put(ctx, [-3, level, dz], s.plaster);
}

type Flight = Omit<Side, "along" | "lanes"> & {
  along: readonly number[];
  lanes: readonly number[];
};

/** One flight up from a floor whose blocks are at `from`. */
function flight(ctx: BuildContext, side: Flight, from: number): void {
  const { ascend } = side;
  const under = { ascend: OPPOSITE[ascend], half: "top" } as const;
  for (const [i, step] of side.along.entries())
    for (const lane of side.lanes) {
      const [dx, dz] = side.on === "x" ? [step, lane] : [lane, step];
      const y = from + 1 + i;
      put(ctx, [dx, y, dz], ctx.mat.stairs("spruce_stairs", { ascend }));
      if (y > FLOOR + 1)
        put(ctx, [dx, y - 1, dz], ctx.mat.stairs("spruce_stairs", under));
    }
}

/** The landing at the head of a flight, in the corner it climbs towards. */
function corner(ctx: BuildContext, side: Flight, y: number): void {
  const turn = { right: [1, -1], front: [1, 1], left: [-1, 1], back: [-1, -1] };
  const [cx = 0, cz = 0] = turn[side.ascend];
  for (const a of [2, 3])
    for (const b of [2, 3])
      if (a + b < 6) put(ctx, [cx * a, y, cz * b], "spruce_planks");
}

/**
 * The newel: one mast up the middle, lit by copper bulbs, in a cage of bars.
 * The bars start at the foot of the flight they guard.
 */
function newel(ctx: BuildContext, s: Style): void {
  for (let y = FLOOR + 1; y < GALLERY; y += 1)
    put(
      ctx,
      [0, y, 0],
      y % 5 === 0
        ? ctx.mat.block("waxed_copper_bulb", { lit: "true" })
        : ctx.mat.axis(s.dark, "y"),
    );
  for (const [dx, from, dz] of [
    [-1, 2, -1],
    [0, 2, -1],
    [1, 2, -1],
    [1, 5, 0],
    [1, 5, 1],
    [0, 8, 1],
    [-1, 8, 1],
    [-1, 11, 0],
  ] as const) {
    // The last flight climbs over the western bars.
    const to = dx < 0 ? GALLERY - 3 - dz : GALLERY;
    for (let y = from; y < to; y += 1) put(ctx, [dx, y, dz], "iron_bars");
  }
}

/** The side away from the quay: two buttresses, a barred slit, a wood store. */
function rear(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  for (const dx of [-3, 3]) {
    for (let y = -4; y <= 3; y += 1) put(ctx, [dx, y, -6], s.stone);
    put(ctx, [dx, 4, -6], mat.stairs(s.stoneStairs, { ascend: "front" }));
    for (let y = -4; y <= 0; y += 1) put(ctx, [dx, y, -7], s.stone);
    put(ctx, [dx, 1, -7], mat.stairs(s.stoneStairs, { ascend: "front" }));
  }
  // The slit runs right through the wall, so the stair's light shows in it.
  for (const y of [4, 5]) {
    put(ctx, [0, y, -5], ctx.AIR);
    put(ctx, [0, y, -4], "iron_bars");
  }
  put(ctx, [0, 3, -5], "waxed_cut_copper");
  put(ctx, [0, 6, -5], "waxed_cut_copper");
  const eave = mat.stairs("waxed_oxidized_cut_copper_stairs", {
    ascend: "front",
  });
  for (let dx = -2; dx <= 2; dx += 1) {
    put(ctx, [dx, 3, -6], eave);
    put(ctx, [dx, 2, -7], eave);
  }
  for (const dx of [-2, 2])
    for (const y of [0, 1]) put(ctx, [dx, y, -7], mat.axis(s.beam, "y"));
  for (const [dx, y] of [
    [-2, 0],
    [-1, 0],
    [0, 0],
    [-2, 1],
    [-1, 1],
  ] as const)
    put(ctx, [dx, y, -6], mat.axis(s.frame, "z"));
  put(ctx, [1, 0, -6], mat.block("barrel", { facing: "up" }));
  put(ctx, [2, 0, -6], mat.block("barrel", { facing: "north" }));
  put(ctx, [2, 1, -6], mat.block("barrel", { facing: "up" }));
  s.hang(CX + 1, 2, CZ - 6);
}

/** Slit windows follow the climb. */
function slits(ctx: BuildContext, s: Style): void {
  for (const [dx, dz, y] of [
    [0, 4, 10],
    [4, 0, 11],
    [0, 4, 20],
    [4, 0, 19],
    [-4, 0, 12],
    [0, -4, 11],
    [0, -4, 18],
  ] as const) {
    for (let k = 0; k < 3; k += 1) put(ctx, [dx, y + k, dz], s.glass);
    put(
      ctx,
      [dx + Math.sign(dx), y - 1, dz + Math.sign(dz)],
      ctx.mat.stairs("waxed_oxidized_cut_copper_stairs", {
        ascend: inward(dx, dz),
        half: "top",
      }),
    );
  }
}

/** The door to the quay, in a timber porch up two steps. */
function quayDoor(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  ctx.clear({ x: CX, y: 2, z: CZ + 3, w: 1, h: 3, d: 3 });
  copperDoor(ctx, [CX, 2, CZ + 4], "north");
  put(ctx, [0, 4, 4], mat.axis(s.beam, "x"));
  for (const dx of [-1, 1])
    for (let y = 2; y <= 4; y += 1)
      put(ctx, [dx, y, 5], mat.axis(s.frame, "y"));
  const step = mat.stairs(s.stoneStairs, { ascend: "back" });
  for (const dx of [-1, 0, 1]) {
    put(ctx, [dx, 5, 5], mat.axis(s.frame, "x"));
    put(ctx, [dx, 1, 6], step);
    put(ctx, [dx, 0, 6], s.masonry);
    put(ctx, [dx, 0, 7], step);
  }
}
