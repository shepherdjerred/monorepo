import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { limbs } from "@shepherdjerred/mc-build/components/limbs/index.ts";

/** A claw of seven roots closing over a glowing seed on a grass pad. */
const build = ((ctx) => {
  ctx.fill({ x: -14, y: 0, z: -14, w: 29, h: 1, d: 29 }, "grass_block");
  const { limb, ball } = limbs(ctx, {
    x: ctx.mat.axis("stripped_pale_oak_wood", "x"),
    y: ctx.mat.axis("stripped_pale_oak_wood", "y"),
    z: ctx.mat.axis("stripped_pale_oak_wood", "z"),
  });
  for (let k = 0; k < 7; k += 1) {
    const a = ((k + 0.5) * Math.PI * 2) / 7;
    const [c, s] = [Math.cos(a), Math.sin(a)];
    limb({
      from: [c * 11, 1, s * 11],
      to: [c * 3, 14, s * 3],
      thick: [1.8, 0.6],
      bend: [c * 3, 3, s * 3],
    });
  }
  ball([0, 3, 0], 2.4, "shroomlight");
}) satisfies BuildProgram;

export default build;
