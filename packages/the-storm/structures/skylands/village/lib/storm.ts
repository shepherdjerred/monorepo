/**
 * Storm villages: every roof is a single slope turned into the wind, low and
 * buttressed in front of it, tall and glazed behind, with a copper rod on top.
 */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Dir } from "@shepherdjerred/mc-build/dsl/types.ts";
import { BEHIND } from "./frame.ts";
import type { Home } from "./home.ts";
import { type House, type Volume, WALL } from "./house.ts";
import { lantern } from "./pieces.ts";
import { type Plot, wedge } from "./roofs.ts";
import type { Style } from "./style.ts";
import { pane, topOf } from "./trim.ts";

export function storm(ctx: BuildContext): Style {
  const { mat } = ctx;
  const rubble = mat.noise(
    [
      ["tuff_bricks", 6],
      ["polished_tuff", 2],
      ["tuff", 2],
    ],
    { scale: 2 },
  );
  const boards = "pale_oak_planks";
  return {
    relief: 1,
    floor: 1,
    palette: {
      base: mat.noise(
        [
          ["cobbled_deepslate", 4],
          ["deepslate_bricks", 3],
          ["tuff_bricks", 2],
        ],
        { scale: 2 },
      ),
      // Stone to the sills, boards over them.
      wall: (x, y, z) => {
        if (y > 1) return `minecraft:${boards}`;
        return typeof rubble === "string" ? rubble : rubble(x, y, z);
      },
      gable: boards,
      post: "dark_oak_log",
      beam: "stripped_dark_oak_log",
      floors: ["dark_oak_planks", "polished_tuff"],
      planks: "dark_oak_planks",
      stairs: "dark_oak_stairs",
      slab: "dark_oak_slab",
      fence: "dark_oak_fence",
      door: "dark_oak_door",
      trapdoor: "dark_oak_trapdoor",
      shelf: "pale_oak_shelf",
      glass: "light_blue_stained_glass_pane",
      stone: "deepslate_bricks",
      stoneStairs: "deepslate_brick_stairs",
      stoneWall: "deepslate_brick_wall",
      roof: {
        full: mat.noise(
          [
            ["deepslate_tiles", 6],
            ["polished_deepslate", 2],
          ],
          { scale: 2 },
        ),
        stairs: "deepslate_tile_stairs",
        slab: "deepslate_tile_slab",
      },
      trim: {
        full: "waxed_exposed_cut_copper",
        stairs: "waxed_exposed_cut_copper_stairs",
        slab: "waxed_exposed_cut_copper_slab",
      },
      bed: "gray",
      rug: ["gray", "light_blue"],
      pot: "potted_pale_oak_sapling",
    },
    window: (house, opening) => {
      const { sheet, u } = opening;
      pane(house, opening);
      const [x, , z] = sheet.at(u, 0, 0);
      // The tall side is glazed up to the roof.
      for (let v = WALL + 1; v < 12; v += 1)
        if (v + house.floor + 1.5 < house.ceiling(x, z)) {
          house.put(sheet.at(u, v, 0), house.palette.glass);
        }
      house.put(
        sheet.at(u, 0, 1),
        mat.stairs("tuff_brick_stairs", { ascend: BEHIND[sheet.dir] }),
      );
    },
    doorway: (house, { sheet, u }) => {
      house.put(sheet.at(u, 2, 0), house.palette.glass);
      house.put(sheet.at(u, 3, 1), mat.axis(house.palette.beam, "x"));
      lantern(house, sheet.at(u, 2, 1), true);
    },
    finish: (house) => {
      rod(house);
    },
  };
}

function highest({ plot, roof }: Volume): number {
  const [x0, z0, x1, z1] = plot;
  return Math.max(
    ...[x0, x1].map((x) => roof.height(x + 0.5, (z0 + z1 + 1) / 2)),
    ...[z0, z1].map((z) => roof.height((x0 + x1 + 1) / 2, z + 0.5)),
  );
}

/** A lightning rod on the highest edge, earthed by a copper strap. */
function rod(house: House): void {
  const [tallest] = house.volumes.toSorted((a, b) => highest(b) - highest(a));
  if (tallest?.lean === undefined) return;
  const { plot, lean } = tallest;
  const { ctx } = house;
  const [x0, z0, x1, z1] = plot;
  const mx = Math.round((x0 + x1) / 2);
  const mz = Math.round((z0 + z1) / 2);
  const spots: Record<Dir, readonly [number, number]> = {
    left: [x0, mz],
    right: [x1, mz],
    back: [mx, z0],
    front: [mx, z1],
  };
  const [x, z] = spots[lean];
  const y = topOf(house, x, z);
  ctx.set(x, y + 1, z, "waxed_copper_block");
  for (let k = 2; k <= 3; k += 1)
    ctx.set(x, y + k, z, "waxed_lightning_rod[facing=up]");
}

const slope = (
  plot: Plot,
  lean: Dir,
  heights: readonly [from: number, to: number],
  round = false,
): Volume => ({
  plot,
  lean,
  round,
  roof: wedge(plot, {
    high: lean,
    from: heights[0],
    to: heights[1],
    round,
    thick: 1.5,
  }),
});

const WARM = { fire: "hearth", beds: 3 } as const;

export const stormHouses: readonly Home[] = [
  {
    // One great slope, high at the back.
    ...WARM,
    volumes: [slope([-6, -6, 6, 5], "back", [6.2, 13])],
    trade: "armorer",
    fireSide: "left",
    beams: [
      ["z", -3],
      ["z", 3],
    ],
    table: [0, 0],
    rug: [-2, -2, 2, 2],
  },
  {
    // Two slopes back to back, one a storey over the other.
    ...WARM,
    volumes: [
      slope([-6, -6, 0, 5], "right", [6.2, 12]),
      slope([-1, -6, 6, 5], "left", [6.2, 9.5]),
    ],
    trade: "cartographer",
    fireSide: "left",
    beams: [
      ["x", -3],
      ["x", 2],
    ],
    rug: [-1, -2, 1, 2],
  },
  {
    // A house in the lee of a round tower with a sliced top.
    ...WARM,
    volumes: [
      slope([-6, -4, 6, 5], "right", [6.2, 9]),
      slope([-6, -6, 0, 0], "left", [10, 15], true),
    ],
    trade: "librarian",
    fireSide: "right",
    beams: [["x", 0]],
    rug: [-3, -1, 0, 2],
  },
  {
    // High at the front, with a lean-to behind.
    ...WARM,
    volumes: [
      slope([-5, -3, 6, 5], "front", [7.5, 12.5]),
      slope([-6, -6, 3, 0], "front", [5.8, 8]),
    ],
    trade: "weaponsmith",
    fireSide: "right",
    beams: [["z", 0]],
    rug: [-1, 0, 1, 2],
  },
];

const SMALL = {
  fire: "hearth",
  beds: 2,
  rug: [-1, -1, 1, 1],
} as const;

export const stormCottages: readonly Home[] = [
  {
    ...SMALL,
    volumes: [slope([-5, -5, 5, 4], "back", [6.2, 11.5])],
    trade: "toolsmith",
    fireSide: "right",
    beams: [["z", 0]],
  },
  {
    ...SMALL,
    volumes: [slope([-5, -5, 5, 4], "left", [6.2, 11])],
    trade: "fisherman",
    fireSide: "right",
    beams: [["x", 0]],
  },
  {
    ...SMALL,
    volumes: [slope([-5, -5, 5, 5], "back", [8, 15], true)],
    trade: "cleric",
    fireSide: "left",
    beams: [["x", 0]],
  },
  {
    ...SMALL,
    volumes: [
      slope([-5, -3, 5, 4], "front", [7, 11]),
      slope([-4, -5, 5, 0], "front", [5.8, 7.6]),
    ],
    trade: "butcher",
    fireSide: "left",
    beams: [["z", 0]],
  },
];

const HALL = {
  fire: "hearth",
  beds: 2,
  feast: 7,
  porthole: 9,
  rug: [-4, -4, 4, 0],
} as const;

export const stormHalls: readonly Home[] = [
  {
    // A tall glazed front, and a sliced round tower behind it.
    ...HALL,
    volumes: [
      slope([-8, -5, 8, 6], "front", [7, 14]),
      slope([-8, -8, 0, 0], "left", [15, 21], true),
    ],
    trade: "librarian",
    second: "cartographer",
    fireSide: "right",
    beams: [
      ["z", -3],
      ["z", 3],
    ],
  },
  {
    // Two slopes meeting over a sliced round tower at the door.
    ...HALL,
    volumes: [
      slope([-8, -8, 0, 4], "right", [6.5, 12]),
      slope([1, -8, 8, 4], "left", [6.5, 10]),
      slope([-4, -1, 4, 7], "back", [13, 19], true),
    ],
    trade: "librarian",
    second: "armorer",
    fireSide: "left",
    beams: [
      ["x", -4],
      ["x", 0],
    ],
  },
];
