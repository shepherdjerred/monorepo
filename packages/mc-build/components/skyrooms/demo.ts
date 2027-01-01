import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  arms,
  dome,
  door,
  room,
  roundRoom,
} from "@shepherdjerred/mc-build/components/skyrooms/index.ts";

const COPPER = {
  full: "waxed_oxidized_cut_copper",
  stairs: "waxed_oxidized_cut_copper_stairs",
  slab: "waxed_oxidized_cut_copper_slab",
};

/** A round mill under a dome, turning its arms, beside a square room. */
const build = ((ctx) => {
  roundRoom(ctx, { x: 0, y: 0, z: 0, h: 10 }, (level) => 4.5 - level * 0.1, {
    wall: "calcite",
    floor: "stone_bricks",
  });
  dome(ctx, [0, 10, 0], { r: 4.2, rise: 4 }, COPPER);
  door(ctx, [0, 0, 4], "front", "spruce_door");
  ctx.fill({ x: 0, y: 9, z: 3, w: 1, h: 1, d: 3 }, "dark_oak_log[axis=z]");
  arms(
    ctx,
    [0, 9, 5],
    { angles: [45, 135, 225, 315], from: 2, to: 8 },
    { spar: "dark_oak_log", width: () => 2, cloth: () => "white_wool" },
  );
  room(
    ctx,
    { x: 9, y: 0, z: -3, w: 7, h: 4, d: 7 },
    { wall: "calcite", floor: "spruce_planks", post: "stripped_spruce_log" },
  );
  door(ctx, [12, 0, 3], "front", "spruce_door");
}) satisfies BuildProgram;

export default build;
