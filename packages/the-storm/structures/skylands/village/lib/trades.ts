/** One corner of a room for each trade: its station and what lies round it. */
import { facing } from "./pieces.ts";
import type { Piece } from "./rooms.ts";

type Trade = {
  /** The block that gives a villager the job. */
  station: string;
  /** What stands left and right of it. */
  beside: readonly [string, string];
  /** What is fixed to the wall over the three, or stacked on them. */
  over: readonly [string, string, string];
  /** Left lying on the table by whoever works here. */
  trace: string;
};

const NONE = "";
/** Stands for the style's own shelf. */
const SHELF = "shelf";

export const TRADES = {
  armorer: {
    station: "blast_furnace",
    beside: ["stone_bricks", "anvil"],
    over: ["waxed_copper_grate", "stone_bricks", NONE],
    trace: "iron_trapdoor",
  },
  butcher: {
    station: "smoker",
    beside: ["bricks", "hay_block"],
    over: ["potted_red_mushroom", "bricks", NONE],
    trace: "cake",
  },
  cartographer: {
    station: "cartography_table",
    beside: ["chiseled_bookshelf", "bookshelf"],
    over: [SHELF, SHELF, SHELF],
    trace: "potted_fern",
  },
  cleric: {
    station: "brewing_stand",
    beside: ["amethyst_block", "bookshelf"],
    over: [NONE, SHELF, "potted_warped_roots"],
    trace: "potted_wither_rose",
  },
  fisherman: {
    station: "barrel",
    beside: ["dried_kelp_block", "chest"],
    over: ["tube_coral_block", SHELF, NONE],
    trace: "sea_pickle[waterlogged=false]",
  },
  fletcher: {
    station: "fletching_table",
    beside: ["target", "chest"],
    over: ["target", SHELF, NONE],
    trace: "potted_oak_sapling",
  },
  leatherworker: {
    station: "water_cauldron[level=3]",
    beside: ["brown_wool", "orange_wool"],
    over: [NONE, SHELF, "potted_brown_mushroom"],
    trace: "brown_carpet",
  },
  librarian: {
    station: "lectern",
    beside: ["bookshelf", "bookshelf"],
    over: ["bookshelf", SHELF, "bookshelf"],
    trace: "potted_blue_orchid",
  },
  mason: {
    station: "stonecutter",
    beside: ["chiseled_stone_bricks", "polished_granite"],
    over: ["decorated_pot", SHELF, "polished_diorite"],
    trace: "flower_pot",
  },
  shepherd: {
    station: "loom",
    beside: ["white_wool", "red_wool"],
    over: ["light_blue_wool", SHELF, NONE],
    trace: "yellow_carpet",
  },
  toolsmith: {
    station: "smithing_table",
    beside: ["crafting_table", "chiseled_stone_bricks"],
    over: [SHELF, SHELF, NONE],
    trace: "flower_pot",
  },
  weaponsmith: {
    station: "grindstone",
    beside: ["blackstone", "chiseled_stone_bricks"],
    over: [NONE, SHELF, NONE],
    trace: "potted_dead_bush",
  },
} as const satisfies Record<string, Trade>;

export type TradeName = keyof typeof TRADES;

export function workbench(name: TradeName): Piece {
  const trade: Trade = TRADES[name];
  return {
    name: `the ${name}`,
    size: [3, 1],
    tall: true,
    where: "middle",
    draw: ({ house, cell, dir }) => {
      const { shelf } = house.palette;
      const put = (u: number, v: number, id: string): void => {
        if (id === NONE) return;
        const block = id === SHELF ? shelf : id;
        // Shelves hang a little higher, clear of what stands below.
        const up = id === SHELF ? 2 : v;
        house.put(cell(u, up, 0), facing(house, block, dir));
      };
      const [left, right] = trade.beside;
      [left, trade.station, right].forEach((id, u) => {
        put(u, 0, id);
      });
      trade.over.forEach((id, u) => {
        put(u, 1, id);
      });
    },
  };
}
