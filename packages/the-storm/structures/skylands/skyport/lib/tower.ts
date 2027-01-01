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
  spiralStair(ctx);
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

/** Shaft: plaster panels set back between eight posts, belted in copper. */
function shaft(ctx: BuildContext, s: Style): void {
  for (const [dx, dz] of octagonCells(4)) {
    if (inWell(dx, dz)) {
      const light = (dx + dz) % 2 === 0;
      put(ctx, [dx, FLOOR, dz], light ? "polished_andesite" : "polished_tuff");
      continue;
    }
    for (let y = 8; y < GALLERY; y += 1) {
      const block = shaftBlock(ctx, s, [Math.abs(dx), y, Math.abs(dz)]);
      if (block !== null) put(ctx, [dx, y, dz], block);
    }
  }
}

function shaftBlock(
  ctx: BuildContext,
  s: Style,
  [ax, y, az]: readonly [number, number, number],
): Material | null {
  if (y === 8 || y === 16) return "waxed_oxidized_cut_copper";
  const post = (ax === 4 && az === 2) || (ax === 2 && az === 4);
  if (post) return ctx.mat.axis(s.frame, "y");
  if (ax !== 4 && az !== 4) return s.plaster;
  const lintel = y === GALLERY - 1 || y === 15;
  return lintel ? ctx.mat.axis(s.beam, ax === 4 ? "z" : "x") : null;
}

/** Once round the well, four cells a side, each side starting at a corner. */
const ROUND = [
  ...[-2, -1, 0, 1].map((i) => [i, -2] as const),
  ...[-2, -1, 0, 1].map((i) => [2, i] as const),
  ...[2, 1, 0, -1].map((i) => [i, 2] as const),
  ...[2, 1, 0, -1].map((i) => [-2, i] as const),
];
const CLIMB = ["right", "front", "left", "back"] as const;

/** Spiral stair round a caged well: each side climbs three, corners rest. */
function spiralStair(ctx: BuildContext): void {
  let y = FLOOR;
  for (let step = 1; step <= 32; step += 1) {
    const i = step % ROUND.length;
    const [dx, dz] = ROUND[i] ?? [0, 0];
    if (i % 4 === 0) put(ctx, [dx, y, dz], "spruce_planks");
    else {
      y += 1;
      const ascend = CLIMB[Math.floor(i / 4)] ?? "right";
      put(ctx, [dx, y, dz], ctx.mat.stairs("spruce_stairs", { ascend }));
      put(
        ctx,
        [dx, y - 1, dz],
        ctx.mat.stairs("spruce_stairs", {
          ascend: OPPOSITE[ascend],
          half: "top",
        }),
      );
    }
    if (step > 3 && step <= 3 + ROUND.length)
      cage(ctx, [dx, FLOOR + 1 + 3 * Math.floor(step / 4), dz]);
  }
}

/** Bars from the foot of a flight and all the way up, so nobody falls down the well. */
function cage(
  ctx: BuildContext,
  [dx, from, dz]: readonly [dx: number, y: number, dz: number],
): void {
  const rx = Math.max(-1, Math.min(1, dx));
  const rz = Math.max(-1, Math.min(1, dz));
  for (let y = from; y < GALLERY; y += 1) put(ctx, [rx, y, rz], "iron_bars");
}

/** The newel: one mast up the middle of the cage, lit by copper bulbs. */
function newel(ctx: BuildContext, s: Style): void {
  for (let y = FLOOR + 1; y < GALLERY; y += 1)
    put(
      ctx,
      [0, y, 0],
      y % 5 === 0
        ? ctx.mat.block("waxed_copper_bulb", { lit: "true" })
        : ctx.mat.axis(s.dark, "y"),
    );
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
    put(ctx, [0, y, -3], "iron_bars");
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
    [0, 3, 10],
    [3, 0, 12],
    [0, 3, 20],
    [3, 0, 19],
    [-3, 0, 21],
    [0, -3, 11],
    [0, -3, 20],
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
