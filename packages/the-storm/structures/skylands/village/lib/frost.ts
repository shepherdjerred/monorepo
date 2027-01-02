/**
 * Frost villages: dark steep roofs that reach almost to the snow, log gables,
 * and a pair of tusks crossed over every one. Fires burn in the middle.
 */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Home } from "./home.ts";
import type { House, Run, Volume } from "./house.ts";
import { lantern } from "./pieces.ts";
import { gable, type Plot } from "./roofs.ts";
import type { Style } from "./style.ts";
import { pane, topOf } from "./trim.ts";

export function frost(ctx: BuildContext): Style {
  const { mat } = ctx;
  const logs = mat.axis("stripped_spruce_log", "x");
  return {
    relief: 1,
    floor: 1,
    palette: {
      base: mat.noise(
        [
          ["cobbled_deepslate", 5],
          ["cobblestone", 3],
          ["andesite", 1],
        ],
        { scale: 2 },
      ),
      wall: logs,
      gable: "spruce_planks",
      post: "spruce_log",
      beam: "dark_oak_log",
      floors: ["spruce_planks", "dark_oak_planks"],
      planks: "spruce_planks",
      stairs: "spruce_stairs",
      slab: "spruce_slab",
      fence: "spruce_fence",
      door: "spruce_door",
      trapdoor: "dark_oak_trapdoor",
      shelf: "spruce_shelf",
      glass: "yellow_stained_glass_pane",
      stone: "polished_deepslate",
      stoneStairs: "polished_deepslate_stairs",
      stoneWall: "polished_deepslate_wall",
      roof: {
        full: mat.noise(
          [
            ["deepslate_tiles", 7],
            ["cracked_deepslate_tiles", 1],
          ],
          { scale: 2 },
        ),
        stairs: "deepslate_tile_stairs",
        slab: "deepslate_tile_slab",
      },
      trim: {
        full: "spruce_planks",
        stairs: "spruce_stairs",
        slab: "spruce_slab",
      },
      bed: "blue",
      rug: ["blue", "light_gray"],
      pot: "potted_spruce_sapling",
    },
    window: (house, opening) => {
      const [x, , z] = opening.sheet.at(opening.u, 0, 0);
      if (house.ceiling(x, z) < house.floor + 4) return;
      pane(house, opening);
      const below = opening.sheet.at(opening.u, 0, 1);
      house.put(below, mat.block("spruce_slab", { type: "top" }));
    },
    doorway: (house, { sheet, u }) => {
      house.put(sheet.at(u, 2, 0), mat.axis(house.palette.beam, "x"));
      house.put(sheet.at(u, 3, 1), mat.axis(house.palette.beam, "x"));
      lantern(house, sheet.at(u, 2, 1), true);
    },
    finish: (house) => {
      for (const run of house.runs()) lights(house, run);
      for (const volume of house.volumes) tusks(house, volume);
    },
  };
}

/** A tall window in the peak of every gable, glowing over the door. */
function lights(house: House, run: Run): void {
  const u = Math.floor((run.length - 1) / 2);
  const [x, , z] = run.sheet.at(u, 0, 0);
  if (run.length < 5 || house.ceiling(x, z) < house.floor + 7) return;
  for (let v = 5; v <= 6; v += 1)
    if (!house.isEmpty(...run.sheet.at(u, v, 0)))
      house.put(run.sheet.at(u, v, 0), house.palette.glass);
}

/** Crossed beams ending in tusks: this style's own mark. */
function tusks(house: House, { plot, ridge }: Volume): void {
  const { ctx } = house;
  if (ridge === undefined) return;
  const [x0, z0, x1, z1] = plot;
  const alongX = ridge === "x";
  const middle = alongX ? (z0 + z1) / 2 : (x0 + x1) / 2;
  for (const end of alongX ? [x0 - 1, x1 + 1] : [z0 - 1, z1 + 1]) {
    const cell = (a: number): readonly [x: number, z: number] =>
      alongX ? [end, middle + a] : [middle + a, end];
    const [cx, cz] = cell(0);
    const top = topOf(house, cx, cz);
    if (house.has(cx, cz) || top < 7) continue;
    for (const side of [-1, 1]) {
      const axis = alongX ? "z" : "x";
      const put = (a: number, y: number, id: string): void => {
        const [x, z] = cell(a * side);
        ctx.set(x, y, z, id);
      };
      put(1, top, ctx.mat.axis("spruce_log", axis));
      put(1, top + 1, ctx.mat.axis("spruce_log", "y"));
      put(2, top + 1, ctx.mat.axis("bone_block", axis));
      put(2, top + 2, ctx.mat.axis("bone_block", "y"));
      put(2, top + 3, "diorite_wall");
    }
  }
}

const tent = (
  plot: Plot,
  ridge: "x" | "z",
  rise: number,
  eave = 3,
): Volume => ({
  plot,
  ridge,
  roof: gable(plot, { ridge, eave, rise, sway: 0.8, over: 1, thick: 1.9 }),
});

const PIT = {
  fire: "pit",
  beds: 3,
} as const;

export const frostHouses: readonly Home[] = [
  {
    // The gable faces the square.
    ...PIT,
    volumes: [tent([-6, -6, 6, 5], "z", 10)],
    trade: "weaponsmith",
    tradeSide: "back",
    beams: [
      ["x", -3],
      ["x", 2],
    ],
    rug: [-1, -2, 1, 2],
  },
  {
    // Side on, entered through a smaller gable.
    ...PIT,
    volumes: [tent([-6, -6, 6, 5], "x", 9.5), tent([-4, 0, 4, 6], "z", 7.4)],
    trade: "leatherworker",
    tradeSide: "left",
    beams: [["z", 0]],
    rug: [-2, -2, 2, 2],
  },
  {
    // Two gables of different height, side by side.
    ...PIT,
    volumes: [tent([-4, -6, 6, 5], "z", 9), tent([-6, -5, -1, 3], "x", 6.5)],
    trade: "fletcher",
    tradeSide: "back",
    beams: [
      ["x", -3],
      ["x", 2],
    ],
    rug: [0, -2, 2, 2],
  },
  {
    // A narrow, very tall one under a deep porch.
    ...PIT,
    volumes: [
      tent([-5, -6, 5, 3], "z", 11),
      {
        plot: [-3, 2, 3, 6],
        open: true,
        roof: gable([-3, 1, 3, 6], {
          ridge: "z",
          eave: 4,
          rise: 4,
          thick: 1.5,
        }),
      },
    ],
    trade: "cartographer",
    tradeSide: "back",
    beams: [["x", -2]],
    rug: [-1, -2, 1, 0],
  },
];

const SMALL = {
  fire: "pit",
  beds: 2,
  tradeSide: "back",
  beams: [["x", 0]],
  rug: [-1, -1, 1, 1],
} as const;

export const frostCottages: readonly Home[] = [
  {
    ...SMALL,
    volumes: [tent([-5, -5, 5, 4], "z", 9)],
    trade: "fisherman",
  },
  {
    ...SMALL,
    volumes: [tent([-5, -5, 5, 5], "x", 8.5), tent([-3, 1, 3, 5], "z", 7)],
    trade: "butcher",
    tradeSide: "left",
  },
  {
    ...SMALL,
    volumes: [tent([-5, -5, 5, 4], "z", 11)],
    trade: "toolsmith",
  },
  {
    ...SMALL,
    volumes: [
      tent([-5, -5, 5, 3], "z", 9),
      {
        plot: [-2, 1, 2, 5],
        open: true,
        roof: gable([-2, 1, 2, 5], {
          ridge: "z",
          eave: 4,
          rise: 3,
          thick: 1.5,
        }),
      },
    ],
    trade: "shepherd",
  },
];

const HALL = {
  fire: "pit",
  beds: 2,
  feast: 5,
  porthole: 9,
  beams: [
    ["x", -4],
    ["x", 0],
    ["x", 4],
  ],
  rug: [-3, -3, 3, 3],
} as const;

export const frostHalls: readonly Home[] = [
  {
    // One long roof, end on to the square.
    ...HALL,
    volumes: [tent([-7, -8, 7, 7], "z", 13.5, 4)],
    trade: "librarian",
    second: "armorer",
  },
  {
    // Side on, with a great gable over the door and another behind.
    ...HALL,
    volumes: [
      tent([-8, -7, 8, 5], "x", 12, 4),
      tent([-5, 0, 5, 7], "z", 11, 4),
      tent([-5, -8, 5, -2], "z", 9.5, 4),
    ],
    trade: "librarian",
    second: "cleric",
  },
];
