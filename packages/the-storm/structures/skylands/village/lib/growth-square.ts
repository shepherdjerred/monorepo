/** The growth squares: moss, water and living wood. */
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import { stack } from "./frame.ts";
import {
  BELL,
  type Column,
  disc,
  HUNG,
  pave,
  pillar,
  type Place,
  turns,
} from "./ground.ts";
import type { Square } from "./squares.ts";

function mossPaving(place: Place): void {
  const ground = place.ctx.mat.noise(
    [
      ["moss_block", 5],
      ["packed_mud", 3],
      ["mud_bricks", 3],
      ["rooted_dirt", 1],
    ],
    { scale: 3 },
  );
  pave(place, () => ground);
}

/** A root out of the ground at one end, over, and back in at the other. */
function rootArch(
  { ctx }: Place,
  half: number,
  tall: number,
  lean: number,
): void {
  for (let i = 0; i <= 60; i += 1) {
    const angle = (Math.PI * i) / 60;
    const x = -Math.cos(angle) * half;
    const y = Math.sin(angle) * tall;
    const z = Math.sin(angle * 2) * lean;
    const thick = 0.75 + 0.5 * (1 - Math.sin(angle));
    const [mx, my, mz] = [Math.round(x), Math.round(y), Math.round(z)];
    for (const [dx, dy, dz] of cellsIn([-1, -1, -1, 1, 1, 1])) {
      const [cx, cy, cz] = [mx + dx, my + dy, mz + dz];
      if (cy >= -1 && Math.hypot(cx - x, cy - y, cz - z) < thick)
        ctx.set(cx, cy, cz, "mangrove_wood[axis=y]");
    }
  }
}

/** Lamps on bent bamboo, and ferns at their feet. */
function bambooLamps({ ctx }: Place): void {
  for (const [x, z] of turns([5, 5])) {
    const dx = -Math.sign(x);
    pillar(
      ctx,
      [x, 0, z],
      [
        "bamboo_fence",
        "bamboo_fence",
        "bamboo_fence",
        "bamboo_slab[type=bottom]",
      ],
    );
    ctx.set(x + dx, 3, z, "bamboo_slab[type=bottom]");
    ctx.set(x + dx, 2, z, HUNG);
    ctx.set(x - dx, -1, z, "moss_block");
    ctx.set(x - dx, 0, z, "fern");
  }
}

const rootPond: Square = (place) => {
  const { ctx } = place;
  mossPaving(place);
  const wet = (x: number, z: number): boolean =>
    Math.hypot(x * 0.85, z) + ctx.noise(x, z, { scale: 3, salt: 5 }) * 1.4 <
    4.6;
  for (const [x, z] of disc(6)) {
    if (!wet(x, z)) continue;
    const deep = Math.hypot(x, z) < 2.6;
    ctx.set(x, -3, z, deep ? "clay" : "mud");
    ctx.set(x, -2, z, deep ? "water" : "mud");
    ctx.set(x, -1, z, "water");
    if ((x * 5 + z * 3 + 40) % 7 === 0) ctx.set(x, 0, z, "lily_pad");
  }
  rootArch(place, 6, 5.2, 0.9);
  // Planks across, to ring the bell from.
  for (let z = -6; z <= 6; z += 1)
    for (const x of [-1, 0]) {
      if (!wet(x, z)) continue;
      ctx.set(x, -1, z, "jungle_slab[type=top,waterlogged=true]");
      ctx.set(x, 0, z, ctx.AIR);
    }
  ctx.set(0, 4, 0, "mangrove_wood[axis=y]");
  ctx.set(0, 3, 0, BELL);
  bambooLamps(place);
};

/** Height of the broken rim of the stump over one of its cells. */
function stumpTop({ ctx }: Place, x: number, z: number): number {
  const jag = ctx.noise(x, z, { scale: 3, octaves: 2, salt: 3 }) * 5;
  return Math.round(4.5 + jag - z * 0.35);
}

const BARK = "jungle_wood[axis=y]";

/** Roots run out between the four ways in. */
function stumpRoot({ ctx }: Place, [x, z]: Column): void {
  const [a, b] = [Math.abs(x), Math.abs(z)];
  const way = Math.min(a, b);
  if (way < 2 || (a !== b && way > 2)) return;
  stack(ctx, [x, z], [0, Math.hypot(x, z) < 5.1 ? 2 : 1], BARK);
}

/** The shell of the stump, open from the ground up to y 3 on four sides. */
function stumpWall(place: Place, [x, z]: Column, gate: boolean): void {
  const { ctx } = place;
  const top = Math.max(stumpTop(place, x, z), 5);
  stack(ctx, [x, z], [gate ? 3 : 0, top], BARK);
  const moss = (x + z) % 3 !== 0;
  ctx.set(
    x,
    top,
    z,
    moss ? "moss_carpet" : "flowering_azalea_leaves[persistent=true]",
  );
}

const hollowStump: Square = (place) => {
  const { ctx } = place;
  mossPaving(place);
  for (const [x, z, r] of disc(5.9)) {
    const gate = Math.min(Math.abs(x), Math.abs(z)) <= 1;
    if (r > 4.5) {
      stumpRoot(place, [x, z]);
      continue;
    }
    ctx.set(x, -1, z, gate ? "mud_bricks" : "moss_block");
    if (r > 3) stumpWall(place, [x, z], gate);
  }
  for (let x = -3; x <= 3; x += 1)
    ctx.set(x, 4, 0, "stripped_jungle_log[axis=x]");
  ctx.set(0, 3, 0, BELL);
  for (const x of [-2, 2]) ctx.set(x, 3, 0, HUNG);
  bambooLamps(place);
};

export const growthSquares = [rootPond, hollowStump] as const;
