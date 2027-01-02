/** Stone, courses and breakage shared by the parts of the Broken Great Bridge. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Dir, Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import { brush } from "@shepherdjerred/mc-build/components/limbs/index.ts";

type Stone = (x: number, y: number, z: number) => string;

/** A material as a function, so one can be built from another. */
const stone = (material: Material): Stone =>
  typeof material === "string" ? () => material : material;

export function masonry(ctx: BuildContext) {
  const { mat } = ctx;
  const field = stone(
    mat.noise(
      [
        ["smooth_sandstone", 7],
        ["sandstone", 3],
      ],
      { scale: 4 },
    ),
  );
  const rubble = stone(
    mat.noise(
      [
        ["cobblestone", 3],
        ["andesite", 2],
        ["sandstone", 2],
      ],
      { scale: 2 },
    ),
  );
  const paving = stone(
    mat.noise(
      [
        ["stone_bricks", 5],
        ["polished_andesite", 3],
        ["cracked_stone_bricks", 1],
        ["mossy_stone_bricks", 1],
      ],
      { scale: 3 },
    ),
  );
  /** Ashlar with a dressed course every sixth block, as on the piers. */
  const wall = (x: number, y: number, z: number): string =>
    ((y % 6) + 6) % 6 === 0 ? "cut_sandstone" : field(x, y, z);

  const { fill, carve } = brush(ctx);
  const stairs = (
    id: string,
    ascend: Dir,
    half: "top" | "bottom" = "bottom",
  ): string => mat.stairs(id, { ascend, half });

  /** How many blocks have fallen from the top of a wall here: 0 to `most`. */
  const fallen = (x: number, z: number, most: number): number =>
    Math.round(
      ctx.noise(x * 2, z * 2, { scale: 6, octaves: 2, salt: 3 }) * most,
    );

  return { ctx, mat, wall, rubble, paving, fill, carve, stairs, fallen };
}
export type Masonry = ReturnType<typeof masonry>;
