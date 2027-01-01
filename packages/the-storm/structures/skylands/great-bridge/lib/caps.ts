/** Three ways the tall tower of a gatehouse ends. */
import {
  cellsIn,
  fitSolid,
} from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  cutCopper,
  lantern,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import type { Gate } from "./gate.ts";

export type Cap = (g: Gate, cx: number) => void;
const CZ = -1;

/** Distance from the tower's axis, as a square. */
const ring = (x: number, z: number, cx: number): number =>
  Math.max(Math.abs(x - cx), Math.abs(z - CZ));

/** Openings in the top storey, two wide on every side, above a parapet. */
function lights(g: Gate, cx: number): void {
  for (const [x, y, z] of cellsIn([
    cx - 3,
    15,
    CZ - 3,
    cx + 3,
    g.top - 2,
    CZ + 3,
  ])) {
    if (ring(x, z, cx) !== 3) continue;
    const u = Math.min(Math.abs(x - cx), Math.abs(z - CZ));
    if (u === 1 && y <= 16 + (g.top % 2)) g.ctx.set(x, y, z, g.ctx.AIR);
  }
}

/** An overhanging course one block out from the walls. */
function cornice(g: Gate, cx: number, y: number): void {
  const { ctx, stairs } = g;
  const id = "smooth_sandstone_stairs";
  for (let u = -3; u <= 3; u += 1) {
    ctx.set(cx + u, y, CZ + 4, stairs(id, "back", "top"));
    ctx.set(cx + u, y, CZ - 4, stairs(id, "front", "top"));
    ctx.set(cx + 4, y, CZ + u, stairs(id, "left", "top"));
    ctx.set(cx - 4, y, CZ + u, stairs(id, "right", "top"));
  }
  for (const a of [-4, 4])
    for (const b of [-4, 4]) ctx.set(cx + a, y, CZ + b, "cut_sandstone");
}

/** A steep copper roof with one corner torn open. */
export const spire: Cap = (g, cx) => {
  const { ctx, mat, top } = g;
  lights(g, cx);
  cornice(g, cx, top);
  for (const [x, y, z] of cellsIn([
    cx - 4,
    top + 1,
    CZ - 4,
    cx + 4,
    top + 9,
    CZ + 4,
  ])) {
    const r = ring(x, z, cx);
    const reach = 4 - Math.floor((y - top - 1) / 2);
    if (r > reach || (r < reach - 1 && reach > 1)) continue;
    const torn =
      (x - cx) * -g.hand + (z - CZ) > 3 &&
      ctx.noise(x * 3 + y, z * 3, { scale: 4, salt: 6 }) > 0.4;
    if (torn && y < top + 7) continue;
    ctx.set(
      x,
      y,
      z,
      y % 2 === 0 ? "waxed_oxidized_cut_copper" : "waxed_weathered_cut_copper",
    );
  }
  ctx.set(cx, top + 10, CZ, "waxed_oxidized_cut_copper");
  ctx.set(cx, top + 11, CZ, mat.block("lightning_rod", { facing: "up" }));
};

/** Battlements, half of them gone. */
export const crown: Cap = (g, cx) => {
  const { ctx, wall, top, fallen } = g;
  lights(g, cx);
  cornice(g, cx, top);
  for (const [x, y, z] of cellsIn([
    cx - 4,
    top + 1,
    CZ - 4,
    cx + 4,
    top + 5,
    CZ + 4,
  ])) {
    const r = ring(x, z, cx);
    if (r !== 4) continue;
    const u = x + z - cx - CZ;
    const merlon = ((u % 4) + 4) % 4 < 2;
    const drop = fallen(x + 5, z - 5, 5) + (x - cx) * -g.hand * 0.3;
    if (y <= top + (merlon ? 5 : 3) - Math.max(0, drop))
      ctx.set(x, y, z, wall(x, y, z));
  }
};

/** An open bell stage under a low copper cap. */
export const belfry: Cap = (g, cx) => {
  const { ctx, mat, wall, top } = g;
  lights(g, cx);
  cornice(g, cx, top);
  const roof = top + 6;
  for (const a of [-3, 3])
    for (const b of [-3, 3])
      for (let y = top + 1; y < roof; y += 1)
        ctx.set(cx + a, y, CZ + b, wall(cx + a, y, CZ + b));
  for (const [x, , z] of cellsIn([cx - 3, top, CZ - 3, cx + 3, top, CZ + 3]))
    if (ring(x, z, cx) < 3) ctx.set(x, top, z, "cut_sandstone");
  for (const [x, , z] of cellsIn([
    cx - 3,
    top + 1,
    CZ - 3,
    cx + 3,
    top + 1,
    CZ + 3,
  ]))
    if (ring(x, z, cx) === 3 && (Math.abs(x - cx) < 3 || Math.abs(z - CZ) < 3))
      ctx.set(x, top + 1, z, "sandstone_wall");
  const reach = (px: number, pz: number): number =>
    Math.max(Math.abs(px - cx - 0.5), Math.abs(pz - CZ - 0.5));
  fitSolid(ctx, {
    bounds: [cx - 5, roof, CZ - 5, cx + 5, roof + 5, CZ + 5],
    inside: (px, py, pz) => reach(px, pz) < 4.7 - (py - roof) * 0.85,
    kit: cutCopper("waxed_oxidized"),
  });
  ctx.set(
    cx,
    roof - 1,
    CZ,
    mat.block("bell", { attachment: "ceiling", facing: "north" }),
  );
  lantern(ctx, [cx + 2, top + 1, CZ + 2], false);
};
