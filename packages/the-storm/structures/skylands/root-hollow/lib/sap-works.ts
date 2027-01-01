/** Where the tree was tapped: sap runs from a cut root into a copper vat. */
import { lantern } from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { ROOM } from "./dig.ts";
import type { Side } from "./side.ts";

/** The great root, its bark cut open to the glowing sap. */
function tappedRoot({ t, x }: Side): void {
  t.live({
    from: [x(19), -3, -3],
    to: [x(18), ROOM - 1, 1],
    thick: [2.4, 3],
  });
  t.fill(
    [Math.min(x(15), x(18)), ROOM + 1, -2, Math.max(x(15), x(18)), -5, 2],
    (_x, y, z) => ((y + z) % 3 === 0 ? "shroomlight" : "resin_block"),
    (a, y, z) =>
      Math.abs(z + 0.3 - (y - ROOM) * 0.25) < 1.2 && t.solid(a, y, z),
  );
}

function vat({ t, x, set, facing }: Side): void {
  const { ctx, mat } = t;
  for (let u = 11; u <= 15; u += 1)
    for (let z = -2; z <= 2; z += 1) {
      const d = Math.hypot(u - 13, z);
      if (d > 2.5) continue;
      const rim = d > 1.5;
      set(u, ROOM, z, rim ? "waxed_cut_copper" : "resin_block");
      if (rim && u !== 15 && (u + z) % 2 === 0)
        set(u, ROOM + 1, z, "waxed_cut_copper_slab[type=bottom]");
    }
  set(13, ROOM, 0, "shroomlight");
  // The spout the sap runs down, out of the cut.
  set(15, ROOM + 1, 0, "waxed_cut_copper");
  ctx.set(
    x(14),
    ROOM + 1,
    0,
    mat.block("resin_clump", { down: "true", [facing.out]: "true" }),
  );
}

/** Cakes of set sap by the far wall, and the tapper's own corner. */
function stores({ t, set, x, facing, out }: Side): void {
  const { ctx, mat } = t;
  for (const [u, z, high] of [
    [15, 7, 2],
    [14, 7, 1],
    [15, 6, 1],
    [16, 6, 2],
  ] as const)
    for (let k = 0; k < high; k += 1)
      set(u, ROOM + k, z, k === 0 ? "chiseled_resin_bricks" : "resin_bricks");
  for (const [u, z] of [
    [15, -7],
    [14, -8],
    [14, -7],
  ] as const)
    set(u, ROOM, z, mat.block("barrel", { facing: "up" }));
  lantern(ctx, [x(14), ROOM + 1, -7], false);
  set(15, ROOM + 1, -7, mat.block("decorated_pot", { facing: facing.inward }));
  set(11, ROOM, 7, mat.stairs("pale_oak_stairs", { ascend: out }));
  set(12, ROOM, 7, "pale_oak_fence");
  set(12, ROOM + 1, 7, "pale_oak_pressure_plate");
  set(17, ROOM, -5, "cauldron");
}

export function sapWorks(side: Side): void {
  const { ctx } = side.t;
  tappedRoot(side);
  vat(side);
  stores(side);
  for (const z of [-4, 4]) {
    const a = side.x(10);
    ctx.set(a, -3, z, "pale_oak_wood");
    for (let y = -4; y > -6; y -= 1)
      ctx.set(a, y, z, ctx.mat.axis("waxed_copper_chain", "y"));
    lantern(ctx, [a, -6, z], true);
  }
}
