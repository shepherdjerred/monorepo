/**
 * Temperate villages: cream plaster in dark timber on a brick plinth, under
 * steep tiled gables with a lifted ridge. Flower troughs under every window.
 */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Home } from "./home.ts";
import type { Column } from "./ground.ts";
import type { House, Run, Volume } from "./house.ts";
import { cone, gable, type Plot } from "./roofs.ts";
import type { Style } from "./style.ts";
import { flowerBox, pane, shutters, topOf } from "./trim.ts";

const FLOWERS = [
  ["potted_red_tulip", "potted_oxeye_daisy", "potted_red_tulip"],
  ["potted_allium", "potted_azure_bluet", "potted_allium"],
  ["potted_poppy", "potted_cornflower", "potted_poppy"],
  ["potted_orange_tulip", "potted_dandelion", "potted_orange_tulip"],
] as const;

export function temperate(ctx: BuildContext): Style {
  const { mat } = ctx;
  const plaster = mat.noise(
    [
      ["calcite", 9],
      ["polished_diorite", 1],
    ],
    { scale: 3 },
  );
  const tiles = mat.noise(
    [
      ["bricks", 7],
      ["granite", 2],
    ],
    { scale: 2 },
  );
  return {
    relief: 1,
    floor: 1,
    palette: {
      base: mat.noise(
        [
          ["cobblestone", 4],
          ["stone_bricks", 4],
          ["mossy_cobblestone", 1],
        ],
        { scale: 2 },
      ),
      wall: plaster,
      gable: plaster,
      post: "dark_oak_log",
      beam: "stripped_dark_oak_log",
      floors: ["oak_planks", "spruce_planks"],
      planks: "dark_oak_planks",
      stairs: "dark_oak_stairs",
      slab: "dark_oak_slab",
      fence: "dark_oak_fence",
      door: "oak_door",
      trapdoor: "spruce_trapdoor",
      shelf: "dark_oak_shelf",
      glass: "glass_pane",
      stone: "bricks",
      stoneStairs: "brick_stairs",
      stoneWall: "brick_wall",
      roof: { full: tiles, stairs: "brick_stairs", slab: "brick_slab" },
      trim: {
        full: "dark_oak_planks",
        stairs: "dark_oak_stairs",
        slab: "dark_oak_slab",
      },
      bed: "red",
      rug: ["red", "white"],
      pot: "potted_oxeye_daisy",
    },
    window: (house, opening) => {
      pane(house, opening);
      shutters(house, opening, 1);
      const [x, , z] = opening.sheet.at(opening.u, 0, 0);
      const box = FLOWERS[Math.abs(x * 3 + z) % FLOWERS.length] ?? FLOWERS[0];
      flowerBox(house, opening, box);
    },
    doorway: (house, { sheet, u }) => {
      const beam = ctx.mat.axis(house.palette.beam, sheet.axis);
      house.put(sheet.at(u, 2, 0), house.palette.glass);
      house.put(sheet.at(u, 3, 1), beam);
      house.put(sheet.at(u, 3, 0), house.palette.glass);
      house.put(
        sheet.at(u, 2, 1),
        mat.block("waxed_copper_lantern", { hanging: "true" }),
      );
    },
    finish: (house) => {
      timber(house);
      finials(house);
    },
  };
}

/** One cell of the braces that stand before a gable. */
function brace(house: House, { sheet, length }: Run, [u, v]: Column): void {
  const d = Math.abs(u - (length - 1) / 2);
  if (d >= 0.6 && (v - 5 + d) % 5 >= 1) return;
  const [x, y, z] = sheet.at(u, v, 1);
  const open = y + 0.7 >= house.ceiling(x, z) || !house.isEmpty(x, y, z);
  if (open || house.isEmpty(...sheet.at(u, v, 0))) return;
  const axis = d < 0.6 ? "y" : sheet.axis;
  house.put([x, y, z], house.ctx.mat.axis(house.palette.beam, axis));
}

/** Upright and slanting braces on the gables, over the eaves beam. */
function timber(house: House): void {
  const { ctx, palette, floor } = house;
  for (const run of house.runs()) {
    for (let u = 0; u < run.length; u += 1)
      for (let v = 5; v < 15; v += 1) brace(house, run, [u, v]);
    // A window high in every gable wide enough for one.
    const middle = Math.floor((run.length - 1) / 2);
    const [x, y, z] = run.sheet.at(middle, 6, 0);
    if (run.length < 5 || house.ceiling(x, z) < floor + 8) continue;
    ctx.set(x, y, z, palette.glass);
    ctx.set(...run.sheet.at(middle, 6, 1), ctx.AIR);
  }
}

/** Curled ends on every ridge. */
function finials(house: House): void {
  const { ctx } = house;
  for (const { plot, ridge } of house.volumes) {
    if (ridge === undefined) continue;
    const [x0, z0, x1, z1] = plot;
    const ends =
      ridge === "x"
        ? [
            [x0 - 1, (z0 + z1) / 2],
            [x1 + 1, (z0 + z1) / 2],
          ]
        : [
            [(x0 + x1) / 2, z0 - 1],
            [(x0 + x1) / 2, z1 + 1],
          ];
    for (const [x = 0, z = 0] of ends) {
      const y = topOf(house, x, z);
      if (house.has(x, z) || y < 7) continue;
      ctx.set(x, y + 1, z, "waxed_cut_copper_slab[type=bottom]");
    }
  }
}

/** The main body, its ridge curling up at the ends. */
const block = (plot: Plot, ridge: "x" | "z", rise: number, eave = 6) => ({
  plot,
  ridge,
  roof: gable(plot, { ridge, eave, rise, sway: 1, power: 1.1, thick: 1.6 }),
});

/** A lower wing with a level ridge that runs into the main roof. */
const wing = (plot: Plot, ridge: "x" | "z", rise: number, eave = 6) => ({
  plot,
  ridge,
  roof: gable(plot, { ridge, eave, rise, power: 1.1, thick: 1.6 }),
});

export const temperateHouses: readonly Home[] = [
  {
    // A long house with a cross gable over the door.
    volumes: [block([-6, -6, 6, 2], "x", 5.5), wing([-3, -2, 3, 5], "z", 3.8)],
    trade: "librarian",
    beds: 3,
    fire: "hearth",
    fireSide: "left",
    beams: [
      ["z", -2],
      ["z", 2],
    ],
    table: [0, -2],
    rug: [-1, -4, 1, 2],
  },
  {
    // An L, with the beds in the back wing.
    volumes: [block([-6, -2, 6, 6], "x", 5.5), wing([0, -6, 6, 2], "z", 4.4)],
    trade: "toolsmith",
    beds: 3,
    fire: "hearth",
    fireSide: "left",
    bedroom: 1,
    beams: [
      ["z", -2],
      ["x", -2],
    ],
    table: [-1, 1],
    rug: [-3, 1, 1, 3],
  },
  {
    // Gable to the street, with a low wing on each side.
    volumes: [block([-4, -6, 4, 6], "z", 6, 7), wing([-6, -4, 6, 2], "x", 3.5)],
    trade: "shepherd",
    beds: 3,
    fire: "hearth",
    fireSide: "back",
    beams: [
      ["x", -2],
      ["x", 2],
    ],
    table: [0, -1],
    rug: [-1, -1, 1, 3],
  },
  {
    // A tall house with a porch along its front.
    volumes: [
      block([-5, -6, 5, 2], "x", 6, 8),
      {
        plot: [-5, 3, 5, 5],
        open: true,
        roof: gable([-5, -1, 5, 5], {
          ridge: "x",
          eave: 4.4,
          rise: 2,
          thick: 1.2,
        }),
      },
    ],
    trade: "cartographer",
    beds: 3,
    fire: "hearth",
    fireSide: "right",
    beams: [["z", 0]],
    table: [0, -2],
    rug: [-2, -3, 2, -1],
  },
];

export const temperateCottages: readonly Home[] = [
  {
    volumes: [block([-5, -4, 5, 4], "x", 5.5)],
    trade: "fletcher",
    beds: 2,
    fire: "hearth",
    fireSide: "right",
    beams: [["z", 0]],
    rug: [-1, -1, 1, 1],
  },
  {
    volumes: [block([-4, -5, 4, 5], "z", 6)],
    trade: "butcher",
    beds: 2,
    fire: "hearth",
    fireSide: "back",
    beams: [["x", 0]],
    rug: [-1, -2, 1, 2],
  },
  {
    volumes: [block([-5, -5, 5, 2], "x", 5), wing([-3, -2, 3, 5], "z", 3.8)],
    trade: "mason",
    beds: 2,
    fire: "hearth",
    fireSide: "left",
    beams: [["z", 0]],
    rug: [-1, -2, 1, 1],
  },
  {
    volumes: [block([-5, -3, 3, 5], "x", 5.5), wing([-1, -5, 5, 1], "z", 4)],
    trade: "leatherworker",
    beds: 2,
    fire: "hearth",
    fireSide: "left",
    beams: [["z", 0]],
    rug: [-2, 0, 0, 2],
  },
];

/** A square tower over the door, with a steep spire. */
const belfry = (plot: Plot, eave: number): Volume => ({
  plot,
  roof: cone(plot, {
    eave,
    rise: 9,
    power: 1.25,
    over: 1,
    thick: 2.2,
    square: true,
  }),
});

const HALL = {
  fire: "hearth",
  beds: 2,
  feast: 7,
  porthole: 9,
  rug: [-4, -4, 4, 0],
} as const;

export const temperateHalls: readonly Home[] = [
  {
    ...HALL,
    volumes: [block([-8, -8, 8, 4], "x", 8, 7), belfry([-3, 2, 3, 7], 13)],
    trade: "librarian",
    second: "cartographer",
    fireSide: "left",
    beams: [
      ["z", -4],
      ["z", 0],
      ["z", 4],
    ],
  },
  {
    ...HALL,
    volumes: [
      block([-5, -8, 7, 7], "z", 8, 7),
      wing([-8, -5, 7, 2], "x", 5, 7),
      belfry([-8, -8, -2, -2], 15),
    ],
    trade: "librarian",
    second: "cleric",
    fireSide: "right",
    beams: [
      ["x", -4],
      ["x", 0],
      ["x", 4],
    ],
  },
];
