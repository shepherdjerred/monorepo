/** Bone, and the round limbs a skeleton is drawn with. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { limbs } from "@shepherdjerred/mc-build/components/limbs/index.ts";

export function skeleton(ctx: BuildContext) {
  const { mat } = ctx;
  /** Weathered bone whose grain runs along `axis`, like the spine's. */
  const grain = (axis: "x" | "y" | "z") =>
    mat.noise(
      [
        [mat.axis("bone_block", axis), 8],
        ["calcite", 1],
      ],
      { scale: 5 },
    );
  const bones = { x: grain("x"), y: grain("y"), z: grain("z") };

  return { ctx, mat, bones, ...limbs(ctx, bones) };
}
export type Skeleton = ReturnType<typeof skeleton>;
