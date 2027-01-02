/** The lowest terrace, hung over the clouds: a pavilion to sit in and a pool to fish. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  cellsIn,
  fitSolid,
} from "@shepherdjerred/mc-build/components/solids/index.ts";
import { lantern } from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { BEAM, PALE, plaster, roofing, type Plan } from "./look.ts";

const POSTS = [
  [-3, -1],
  [-3, 2],
  [3, -1],
  [3, 2],
  [-1, 3],
  [1, 3],
] as const;

/** Radius of the hat at a share of its height. */
const reach = (t: number): number =>
  5.2 * (0.35 * (1 - t) ** 4 + 0.65 * (1 - t));

/** Six posts and a slate hat, open to the void; one mat, one bell. */
export function pavilion(
  ctx: BuildContext,
  x: number,
  y: number,
  z: number,
): void {
  for (const [dx, dz] of POSTS)
    ctx.fill({ x: x + dx, y, z: z + dz, w: 1, h: 4, d: 1 }, `${BEAM}[axis=y]`);
  fitSolid(ctx, {
    bounds: [x - 5, y + 4, z - 5, x + 5, y + 9, z + 6],
    inside: (px, py, pz) =>
      Math.hypot(px - x - 0.5, pz - z - 1) < reach((py - y - 4) / 5),
    kit: roofing(ctx),
  });
  lantern(ctx, [x, y + 3, z], true);
  for (const [dx, , dz] of cellsIn([-1, 0, -1, 1, 0, 1]))
    ctx.set(
      x + dx,
      y,
      z + dz,
      dx === 0 && dz === 0 ? "blue_carpet" : "light_gray_carpet",
    );
  ctx.set(x + 2, y, z - 1, "bell[attachment=floor,facing=west]");
  ctx.set(x - 2, y, z - 1, "potted_blue_orchid");
}

/** A pool let into the deck, two deep, with a sitting stone and a catch barrel. */
export function pool(ctx: BuildContext, at: Plan, y: number): void {
  const white = plaster(ctx);
  for (const [x, v, z] of cellsIn([
    at.x0 - 1,
    y - 5,
    at.z0 - 1,
    at.x1 + 1,
    y - 1,
    at.z1 + 1,
  ])) {
    const rim = x < at.x0 || x > at.x1 || z < at.z0 || z > at.z1;
    const block = rim || v === y - 5 ? white : "water";
    ctx.set(x, v, z, rim && v === y - 1 ? String(PALE.full) : block);
  }
  for (const [dx, dz] of [
    [0, 0],
    [1, 0],
    [0, 1],
  ] as const)
    ctx.set(at.x0 + dx, y, at.z0 + dz, "lily_pad");
  ctx.set(at.x1 + 1, y, at.z1 + 1, "barrel[facing=up]");
  ctx.set(
    at.x1,
    y,
    at.z1 + 1,
    ctx.mat.stairs("spruce_stairs", { ascend: "front" }),
  );
}
