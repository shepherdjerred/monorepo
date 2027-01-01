/** The way down to the heart, and the heart: still beating, still warm. */
import { ARENA, HEART } from "./dig.ts";
import { bearing, polar, type Timber } from "./timber.ts";

/** Two flights under the path, and the arch they start from. */
function descent({ ctx, mat, live }: Timber): void {
  for (let k = 1; k <= 5; k += 1)
    for (let s = 0; s < 3; s += 1) {
      const down = mat.stairs("resin_brick_stairs", { ascend: "right" });
      ctx.set(-2 - k, ARENA - k, -17 + s, down);
      const on = mat.stairs("resin_brick_stairs", { ascend: "back" });
      ctx.set(-10 + s, ARENA - 5 - k, -15 + k, on);
    }
  for (const s of [-1, 1]) {
    live({
      from: [s * 5, ARENA - 1, -13],
      to: [s * 2.5, ARENA + 6, -13],
      thick: [1.3, 0.9],
      bend: [s * 1.2, 0, 0],
      material: "stripped_mangrove_wood",
    });
  }
  for (const [x, y, z] of [
    [0, ARENA + 1, -19],
    [-11, ARENA - 3, -16],
    [-9, HEART + 4, -9],
  ] as const)
    ctx.set(x, y, z, "shroomlight");
}

/** A closed copper door, so nobody glides in: the heart is walked into. */
function door({ ctx, mat, fill }: Timber): void {
  fill([-10, HEART, -8, -8, HEART + 3, -8], "stripped_mangrove_wood");
  for (const [k, half] of ["lower", "upper"].entries())
    ctx.set(
      -9,
      HEART + k,
      -8,
      mat.block("waxed_copper_door", { facing: "south", half, hinge: "left" }),
    );
  ctx.set(-9, HEART + 2, -8, "shroomlight");
}

/** Roots close round the chamber like ribs and meet over the heart. */
function ribs({ live }: Timber): void {
  for (let k = 0; k < 8; k += 1) {
    const b = k * 45 + 6;
    if (k === 1) continue;
    const [x0, z0] = polar(b, 10.6);
    const [x1, z1] = polar(b, 9);
    const [x2, z2] = polar(b + 15, 2);
    live({ from: [x0, HEART - 1, z0], to: [x1, -32, z1], thick: [1, 0.8] });
    live({ from: [x1, -32, z1], to: [x2, -30, z2], thick: [0.8, 0.7] });
  }
}

/** The heart hangs from its own roots, two blocks clear of the floor. */
function beat({ ctx, fill, live, ball }: Timber): void {
  const centre = HEART + 4;
  const size = (x: number, y: number, z: number): number =>
    Math.hypot(x / 3.1, (y - centre) / 2.7, z / 2.9) +
    Math.sin(x * 1.7 + y) * 0.06;
  fill(
    [-4, HEART + 1, -4, 4, HEART + 7, 4],
    (x, y, z) => {
      const vein = Math.sin(x * 1.3 + z * 0.9 + y * 1.9);
      if (vein > 0.45) return "shroomlight";
      return vein < -0.75 ? "ochre_froglight" : "resin_block";
    },
    (x, y, z) => size(x, y, z) < 1,
  );
  for (const b of [85, 265]) {
    const [x0, z0] = polar(b, 2.9);
    const [x1, z1] = polar(b + 12, 3.3);
    const [x2, z2] = polar(b + 30, 5);
    live({ from: [x0, -30, z0], to: [x1, centre - 1, z1], thick: [0.7, 0.6] });
    live({
      from: [x1, centre - 1, z1],
      to: [x2, HEART - 1, z2],
      thick: [0.6, 0.9],
    });
  }
  // Its warmth has set the floor under it, and runs out to the walls.
  fill([-9, HEART - 1, -9, 9, HEART - 1, 9], "resin_bricks", (x, _y, z) => {
    const r = Math.hypot(x, z);
    return r < 3.6 || (r < 9 && (bearing(x, z) + 9) % 45 < 60 / r);
  });
  ball([0, HEART - 1, 0], 1.5, "resin_bricks");
  ctx.set(0, HEART, 0, "shroomlight");
  ctx.set(0, HEART - 1, 0, "ochre_froglight");
}

/** The vault stands in the roots in front, with what people left for it. */
function offering({ ctx, mat, fill, live }: Timber): void {
  fill([-1, HEART, 5, 1, HEART + 3, 9], ctx.AIR);
  fill([-1, HEART, 6, 1, HEART, 7], "chiseled_resin_bricks");
  ctx.set(0, HEART + 1, 7, mat.block("vault", { facing: "south" }));
  for (const s of [-1, 1]) {
    live({
      from: [s * 4, HEART - 1, 7],
      to: [s * 1, HEART + 3, 7],
      thick: [0.6, 0.5],
      bend: [s * 0.8, 0.6, 0],
    });
    ctx.set(s, HEART + 1, 6, "orange_candle[candles=3,lit=true]");
    ctx.set(s * 2, HEART, 8, "white_candle[candles=2,lit=true]");
  }
  ctx.set(-5, HEART, 7, mat.block("decorated_pot", { facing: "south" }));
  ctx.set(5, HEART, 7, mat.block("decorated_pot", { facing: "south" }));
}

export function heart(t: Timber): void {
  ribs(t);
  descent(t);
  beat(t);
  offering(t);
  door(t);
}
