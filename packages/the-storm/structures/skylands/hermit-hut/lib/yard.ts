/** Ground, planting and fittings shared by the three huts. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";

/** Turf for the whole plot, rounded at the corners, with soil under it. */
export function turf(ctx: BuildContext): void {
  for (let x = -6; x <= 6; x += 1)
    for (let z = -6; z <= 6; z += 1) {
      if (Math.hypot(x, z) >= 7.6) continue;
      ctx.set(x, -1, z, "grass_block");
      ctx.set(x, -2, z, "dirt");
      ctx.set(x, -3, z, "dirt");
    }
}

/** Worn path along a list of cells. */
export function path(
  ctx: BuildContext,
  cells: readonly (readonly [number, number])[],
): void {
  for (const [x, z] of cells)
    ctx.set(x, -1, z, ctx.rng() > 0.3 ? "dirt_path" : "coarse_dirt");
}

/** Split logs, ends showing toward +x; `rows` gives each layer's length in z. */
export function woodpile(
  ctx: BuildContext,
  pile: { x: number; z: number; rows: readonly number[]; log: string },
): void {
  for (const [y, length] of pile.rows.entries())
    for (let i = 0; i < length; i += 1)
      ctx.set(pile.x, y, pile.z + i, ctx.mat.axis(pile.log, "x"));
}

export function plants(
  ctx: BuildContext,
  list: readonly (readonly [number, number, string])[],
): void {
  for (const [x, z, id] of list) ctx.set(x, 0, z, ctx.mat.block(id));
}

/** The Skywrights' lantern, hung under a full block or stood on one. */
export function lamp(
  ctx: BuildContext,
  [x, y, z]: readonly [x: number, y: number, z: number],
  hanging: boolean,
): void {
  ctx.set(
    x,
    y,
    z,
    ctx.mat.block("waxed_copper_lantern", { hanging: hanging.toString() }),
  );
}

/** A front door, both halves. */
export function door(
  ctx: BuildContext,
  [x, z]: readonly [x: number, z: number],
  hinge: "left" | "right",
): void {
  for (const [y, half] of [
    [0, "lower"],
    [1, "upper"],
  ] as const)
    ctx.set(
      x,
      y,
      z,
      ctx.mat.block("spruce_door", { facing: "north", half, hinge }),
    );
}

/**
 * The mark of every Skylands building: a small round copper porthole, three
 * blocks across, its corners rounded off with stairs.
 */
export function roundel(
  ctx: BuildContext,
  spec: { axis: "x" | "z"; plane: number; at: number; y: number },
): void {
  const { axis, plane, at, y } = spec;
  const put = (a: number, b: number, block: string): void => {
    if (axis === "z") ctx.set(at + a, y + b, plane, block);
    else ctx.set(plane, y + b, at + a, block);
  };
  put(0, 0, "glass_pane");
  for (const side of [-1, 1]) {
    put(side, 0, "waxed_cut_copper");
    put(0, side, "waxed_cut_copper");
  }
  // Each corner stair climbs towards the middle of the window.
  const [low, high] =
    axis === "z" ? (["right", "left"] as const) : (["front", "back"] as const);
  for (const [b, half] of [
    [-1, "top"],
    [1, "bottom"],
  ] as const) {
    const corner = "waxed_cut_copper_stairs";
    put(-1, b, ctx.mat.stairs(corner, { ascend: low, half }));
    put(1, b, ctx.mat.stairs(corner, { ascend: high, half }));
  }
}
