/** The wood, sap and earth of the great tree, and how its roots are drawn. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Cell } from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { limbs } from "@shepherdjerred/mc-build/components/limbs/index.ts";

export const BARK = "pale_oak_wood";
/** Under the ground the tree still lives, and its wood is warm. */
export const LIVE = "stripped_birch_wood";
export const WOOD = "stripped_pale_oak_wood";

/** A flat spot seen from the middle: degrees from the back, turning left. */
export const bearing = (x: number, z: number): number =>
  ((Math.atan2(-x, -z) * 180) / Math.PI + 360) % 360;
/** The cell `r` out from the middle at a bearing. */
export const polar = (
  degrees: number,
  r: number,
): readonly [number, number] => {
  const a = (degrees * Math.PI) / 180;
  return [-Math.sin(a) * r, -Math.cos(a) * r];
};

export function timber(ctx: BuildContext) {
  const { mat } = ctx;
  /** Two woods in patches, their grain along the limb. */
  const grained = (most: string, some: string) => {
    const along = (axis: "x" | "y" | "z") =>
      mat.noise(
        [
          [mat.axis(most, axis), 7],
          [mat.axis(some, axis), 2],
        ],
        { scale: 5 },
      );
    return { x: along("x"), y: along("y"), z: along("z") };
  };
  /** Dead wood above ground, bleached, with the bark still on in places. */
  const { fill, carve, ball, limb: root } = limbs(ctx, grained(WOOD, BARK));
  const { limb: live } = limbs(ctx, grained(LIVE, "stripped_oak_wood"));
  const earth = mat.noise(
    [
      ["packed_mud", 6],
      ["muddy_mangrove_roots", 3],
      ["brown_terracotta", 2],
    ],
    { scale: 4 },
  );
  const leaves = (id: string): string => mat.block(id, { persistent: "true" });
  const free = (x: number, y: number, z: number): boolean =>
    ctx.get(x, y, z).endsWith("air");
  const solid = (x: number, y: number, z: number): boolean =>
    /wood$|wood\[|log|mud|terracotta|mangrove_roots|resin_b|light$|leaves|moss_block|stem|mushroom_block|hyphae|planks/u.test(
      ctx.get(x, y, z),
    );
  /** Glow berries from the ceiling at `top` down, never nearer a floor than 3. */
  const berries = ([x, top, z]: Cell, length: number): void => {
    if (!solid(x, top + 1, z)) return;
    let n = 0;
    while (n < length && free(x, top - n, z) && free(x, top - n - 3, z)) n += 1;
    for (let k = 0; k < n; k += 1)
      ctx.set(
        x,
        top - k,
        z,
        mat.block(k === n - 1 ? "cave_vines" : "cave_vines_plant", {
          berries: ((n - k) % 2 === 1).toString(),
        }),
      );
  };
  return {
    ctx,
    mat,
    earth,
    fill,
    carve,
    ball,
    root,
    live,
    leaves,
    free,
    solid,
    berries,
  };
}
export type Timber = ReturnType<typeof timber>;
