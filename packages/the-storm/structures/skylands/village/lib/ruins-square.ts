/** The ruins squares: pale stone that was here before the village. */
import type { Dir } from "@shepherdjerred/mc-build/dsl/types.ts";
import { BEHIND, stack } from "./frame.ts";
import {
  BELL,
  bench,
  type Column,
  disc,
  HUNG,
  LAMP,
  pave,
  pillar,
  type Place,
  turns,
} from "./ground.ts";
import { dome } from "./roofs.ts";
import { cover, type Square } from "./squares.ts";

function sandPaving(place: Place): void {
  const { ctx } = place;
  const worn = ctx.mat.noise(
    [
      ["cut_sandstone", 4],
      ["smooth_sandstone", 4],
      ["sandstone", 2],
    ],
    { scale: 2 },
  );
  pave(place, (x, z, r) => {
    if (r > 6.4 && r < 7.4) return "terracotta";
    return r < 6 && Math.abs(Math.abs(x) - Math.abs(z)) < 1
      ? "terracotta"
      : worn;
  });
  const tall = [5, 2, 4, 3];
  for (const [i, [x, z]] of turns([5, 5]).entries()) {
    const height = tall[i] ?? 3;
    ctx.set(x, 0, z, "chiseled_sandstone");
    for (let y = 1; y < height; y += 1)
      ctx.set(x, y, z, "quartz_pillar[axis=y]");
    ctx.set(x, height, z, "chiseled_quartz_block");
    ctx.set(x, height + 1, z, LAMP);
  }
  // The rest of the shortest one lies where it fell.
  for (const x of [-3, -2]) ctx.set(x, 0, 6, "quartz_pillar[axis=x]");
}

/** An eight-pointed star: a square and a diamond laid over each other. */
function inStar(x: number, z: number): boolean {
  const [a, b] = [Math.abs(x), Math.abs(z)];
  return Math.max(a, b) <= 3 || a + b <= 4;
}

const starFountain: Square = (place) => {
  const { ctx } = place;
  sandPaving(place);
  for (const [x, z] of disc(5)) {
    if (!inStar(x, z)) continue;
    const rim = [...turns([1, 0]), ...turns([1, 1])].some(
      ([dx, dz]) => !inStar(x + dx, z + dz),
    );
    ctx.set(x, -1, z, rim ? "cut_sandstone" : "cyan_terracotta");
    ctx.set(x, 0, z, rim ? "smooth_sandstone" : "water");
  }
  pillar(
    ctx,
    [0, 0, 0],
    [
      "chiseled_quartz_block",
      "quartz_pillar[axis=y]",
      "quartz_pillar[axis=y]",
      "waxed_oxidized_cut_copper",
      LAMP,
    ],
  );
  for (const [x, z, out] of turns([0, 1]))
    ctx.set(
      x,
      3,
      z,
      ctx.mat.stairs("waxed_oxidized_cut_copper_stairs", {
        ascend: BEHIND[out],
        half: "top",
      }),
    );
  ctx.set(0, 0, -6, "chiseled_sandstone");
  ctx.set(0, 1, -6, "bell[attachment=floor,facing=south]");
};

/** One column of the kiosk: a floor inside four corner piers with arches. */
function kioskColumn({ ctx, palette }: Place, [x, z]: Column): void {
  const [a, b] = [Math.abs(x), Math.abs(z)];
  if (Math.max(a, b) < 3) {
    const star = a + b === 2 || a + b === 0;
    ctx.set(x, -1, z, star ? "cyan_terracotta" : "smooth_sandstone");
    return;
  }
  ctx.set(x, 5, z, palette.gable);
  ctx.set(x, 6, z, "smooth_quartz");
  if (a === b) {
    ctx.set(x, 0, z, "cut_sandstone");
    stack(ctx, [x, z], [1, 5], palette.gable);
  }
  if (Math.min(a, b) !== 2) return;
  const onX: Dir = x < 0 ? "left" : "right";
  const onZ: Dir = z < 0 ? "back" : "front";
  const arch = { ascend: b === 3 ? onX : onZ, half: "top" } as const;
  ctx.set(x, 4, z, ctx.mat.stairs("mud_brick_stairs", arch));
}

const domedKiosk: Square = (place) => {
  const { ctx, palette } = place;
  sandPaving(place);
  for (let x = -3; x <= 3; x += 1)
    for (let z = -3; z <= 3; z += 1) kioskColumn(place, [x, z]);
  const copper = "waxed_oxidized_cut_copper";
  cover(
    place,
    dome({
      x: 0,
      z: 0,
      r: 3.4,
      base: 7,
      kit: { full: copper, stairs: `${copper}_stairs`, slab: `${copper}_slab` },
    }),
  );
  for (let x = -2; x <= 2; x += 1)
    ctx.set(x, 5, 0, ctx.mat.axis(palette.beam, "x"));
  ctx.set(0, 4, 0, BELL);
  for (const x of [-2, 2]) ctx.set(x, 4, 0, HUNG);
  let top = 14;
  while (ctx.get(0, top, 0) === ctx.KEEP) top -= 1;
  ctx.set(0, top + 1, 0, "waxed_cut_copper");
  for (const [x, z, away] of turns([5, 0])) bench(place, [x, z], QUARTER[away]);
};

/** The way out from a column that starts at +x. */
const QUARTER: Readonly<Record<Dir, Dir>> = {
  front: "right",
  left: "front",
  back: "left",
  right: "back",
};

export const ruinsSquares = [starFountain, domedKiosk] as const;
