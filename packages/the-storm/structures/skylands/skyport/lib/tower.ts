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
  lanternChain(ctx, s);
  slits(ctx, s);
  gallery(ctx, s);
  quayDoor(ctx, s);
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

/** Spiral stair round an open well: each side climbs three, corners rest. */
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
    const rx = Math.max(-1, Math.min(1, dx));
    const rz = Math.max(-1, Math.min(1, dz));
    if (step > 3) put(ctx, [rx, y + 1, rz], "spruce_fence");
  }
}

/** A chain of lanterns down the well. */
function lanternChain(ctx: BuildContext, s: Style): void {
  for (let y = GALLERY - 1; y >= 5; y -= 1)
    if (y % 5 === 0) s.hang(CX, y, CZ);
    else put(ctx, [0, y, 0], ctx.mat.axis(s.copper.chain, "y"));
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
