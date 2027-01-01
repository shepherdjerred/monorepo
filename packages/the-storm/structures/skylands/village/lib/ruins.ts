/**
 * Desert, badlands and savanna villages: thick mud walls with deep windows,
 * white parapets, green copper domes, and a slotted tower that catches wind.
 */
import {
  cellsIn,
  type Kit,
} from "@shepherdjerred/mc-build/components/solids/index.ts";
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Dir } from "@shepherdjerred/mc-build/dsl/types.ts";
import { OUT } from "./frame.ts";
import type { Home } from "./home.ts";
import type { House, Opening, Volume } from "./house.ts";
import { lantern } from "./pieces.ts";
import { dome, flat, type Plot } from "./roofs.ts";
import type { Style } from "./style.ts";
import { topOf } from "./trim.ts";

const WHITE = "calcite";
const COPPER: Kit = {
  full: "waxed_oxidized_cut_copper",
  stairs: "waxed_oxidized_cut_copper_stairs",
  slab: "waxed_oxidized_cut_copper_slab",
};

export function ruins(ctx: BuildContext): Style {
  const { mat } = ctx;
  const mud = mat.noise(
    [
      ["mud_bricks", 5],
      ["packed_mud", 5],
      ["brown_terracotta", 1],
    ],
    { scale: 3 },
  );
  const stone: Kit = {
    full: "smooth_sandstone",
    stairs: "smooth_sandstone_stairs",
    slab: "smooth_sandstone_slab",
  };
  return {
    relief: 1,
    floor: 0,
    thick: true,
    palette: {
      base: "cut_sandstone",
      wall: (x, y, z) => {
        // Old stone shows through the mud near the ground.
        const worn = ctx.noise(x + y * 3, z, { scale: 4, salt: 2 }) * 3;
        if (y < worn - 1) return "minecraft:cut_sandstone";
        return typeof mud === "string" ? mud : mud(x, y, z);
      },
      gable: mud,
      post: "stripped_acacia_log",
      beam: "stripped_dark_oak_log",
      floors: ["smooth_sandstone", "terracotta"],
      planks: "acacia_planks",
      stairs: "acacia_stairs",
      slab: "acacia_slab",
      fence: "acacia_fence",
      door: "acacia_door",
      trapdoor: "acacia_trapdoor",
      shelf: "acacia_shelf",
      glass: "orange_stained_glass_pane",
      stone: WHITE,
      flue: mud,
      stoneStairs: "diorite_stairs",
      stoneWall: "diorite_wall",
      roof: stone,
      trim: stone,
      bed: "orange",
      rug: ["orange", "cyan"],
      pot: "potted_cactus",
    },
    window: niche,
    doorway: portal,
    finish: (house) => {
      parapet(house);
      rafters(house);
      knobs(house);
    },
  };
}

/** A window cut through the thickness of the wall, arched outside. */
function niche(house: House, { sheet, u }: Opening): void {
  const { ctx, palette } = house;
  for (const v of [1, 2]) {
    house.put(sheet.at(u, v, 1), ctx.AIR);
    house.put(sheet.at(u, v, 0), palette.glass);
  }
  house.put(
    sheet.at(u, 3, 1),
    ctx.mat.block("smooth_quartz_slab", { type: "top" }),
  );
  house.put(sheet.at(u, 0, 1), WHITE);
  for (const side of [-1, 1]) house.put(sheet.at(u + side, 3, 1), WHITE);
}

/** A white surround, and a striped awning over the step. */
function portal(house: House, { sheet, u }: Opening): void {
  const { ctx } = house;
  for (const side of [-1, 1])
    for (let v = 0; v <= 3; v += 1) house.put(sheet.at(u + side, v, 1), WHITE);
  house.put(sheet.at(u, 3, 1), WHITE);
  house.put(sheet.at(u, 2, 0), WHITE);
  lantern(house, sheet.at(u, 2, 1), true);
  const facing = ctx.mat.facing("front");
  for (const side of [-1, 0, 1])
    house.put(
      sheet.at(u + side, 3, 2),
      ctx.mat.block(
        side === 0 ? "birch_trapdoor" : "waxed_oxidized_copper_trapdoor",
        { facing, half: "top", open: "false" },
      ),
    );
}

/** White coping with worn gaps, and points at the corners. */
function parapet(house: House): void {
  const { ctx } = house;
  for (const [x, z] of house.cells((a, b) => house.has(a, b))) {
    const own = house.ceiling(x, z);
    const y = Math.round(own) + 1;
    /** True where the roof stops or steps down on this side. */
    const falls = (dir: Dir): boolean => {
      const [dx, dz] = OUT[dir];
      const next = house.has(x + dx, z + dz);
      return !next || house.ceiling(x + dx, z + dz) < own - 1;
    };
    const acrossX = falls("left") || falls("right");
    const acrossZ = falls("front") || falls("back");
    const domed = house.roofAt(x + 0.5, z + 0.5)?.roof.kit !== undefined;
    if (domed || (!acrossX && !acrossZ) || !house.isEmpty(x, y, z)) continue;
    const worn = ctx.noise(x, z, { scale: 3, octaves: 1, salt: 9 }) > 0.72;
    const corner = acrossX && acrossZ;
    const low = worn && !corner;
    ctx.set(x, y, z, low ? "diorite_slab[type=bottom]" : WHITE);
    if (corner) ctx.set(x, y + 1, z, "diorite_wall");
  }
}

/** A bright copper knob on every dome. */
function knobs(house: House): void {
  for (const { plot, crown } of house.volumes) {
    if (crown !== true) continue;
    const x = (plot[0] + plot[2]) / 2;
    const z = (plot[1] + plot[3]) / 2;
    const y = topOf(house, x, z);
    house.ctx.set(x, y + 1, z, "waxed_copper_block");
    house.ctx.set(x, y + 2, z, "diorite_wall");
  }
}

/** Ends of the roof beams, showing in a row under the parapet. */
function rafters(house: House): void {
  for (const run of house.runs())
    for (let u = 0; u < run.length; u += 2) {
      const [x, y, z] = run.sheet.at(u, 4, 2);
      const wall = run.sheet.at(u, 4, 1);
      if (house.isEmpty(...wall) || !house.isEmpty(x, y, z)) continue;
      if (Math.abs(x) > 7 || Math.abs(z) > 7) continue;
      const axis = run.sheet.axis === "x" ? "z" : "x";
      house.put([x, y, z], house.ctx.mat.axis("stripped_dark_oak_log", axis));
    }
}

/** The wind tower: this style's own mark. Open slots draw air down to the room. */
export function windTower(
  house: House,
  [x, z]: readonly [x: number, z: number],
  top: number,
): void {
  const { ctx, palette } = house;
  const from = Math.round(house.ceiling(x, z)) + 1;
  for (const [cx, y, cz] of cellsIn([x - 1, from, z - 1, x + 1, top, z + 1])) {
    const corner = cx !== x && cz !== z;
    const slot = y > from + 1 && y < top && !corner;
    const core = cx === x && cz === z;
    if (core) ctx.set(cx, y, cz, "stripped_dark_oak_log[axis=y]");
    else if (slot) ctx.set(cx, y, cz, "waxed_oxidized_copper_bars");
    else ctx.set(cx, y, cz, y === top ? WHITE : palette.gable);
  }
  for (const [cx, , cz] of cellsIn([x - 1, 0, z - 1, x + 1, 0, z + 1]))
    if (cx !== x || cz !== z)
      ctx.set(cx, top + 1, cz, "diorite_slab[type=bottom]");
  ctx.set(x, top + 1, z, WHITE);
}

const box = (plot: Plot, top: number): Volume => ({
  plot,
  roof: flat(plot, top),
});

const cupola = (x: number, z: number, r: number, base: number): Volume => ({
  plot: [x - 2, z - 2, x + 2, z + 2],
  crown: true,
  roof: dome({ x, z, r, base, tall: 1.15, kit: COPPER }),
});

export const ruinsHouses: readonly Home[] = [
  {
    // A dome over the living room, a low bedroom beside it.
    volumes: [
      box([-5, -6, 4, 5], 6),
      box([0, -6, 6, 1], 5),
      cupola(-1, -1, 3.5, 7),
    ],
    trade: "mason",
    beds: 3,
    fire: "hearth",
    fireSide: "left",
    beams: [["x", -3]],
    rug: [-1, -1, 1, 2],
    extra: (house) => {
      windTower(house, [4, -4], 12);
    },
  },
  {
    // Two blocks of different height, stepping down from the street.
    volumes: [box([-6, -6, 2, 5], 8), box([-1, -4, 6, 5], 6)],
    trade: "weaponsmith",
    beds: 3,
    fire: "hearth",
    fireSide: "left",
    bedroom: 0,
    beams: [
      ["x", -2],
      ["x", 2],
    ],
    rug: [-3, -1, -1, 2],
    extra: (house) => {
      windTower(house, [-4, -4], 14);
    },
  },
  {
    // Three small domes in a row.
    volumes: [
      box([-6, -5, 6, 4], 6),
      cupola(-4, -1, 2.5, 6),
      cupola(4, -1, 2.5, 6),
      cupola(0, -1, 3.5, 7),
    ],
    trade: "cleric",
    beds: 3,
    fire: "hearth",
    fireSide: "back",
    beams: [
      ["z", -3],
      ["z", 3],
    ],
    table: [0, -1],
    rug: [-2, -2, 2, 1],
  },
  {
    // A court in front, walled on two sides.
    volumes: [
      box([-6, -6, 6, 1], 6),
      box([-6, -2, -2, 6], 5),
      cupola(2, -2, 3.5, 7),
    ],
    trade: "armorer",
    beds: 3,
    fire: "hearth",
    fireSide: "right",
    beams: [["z", -1]],
    rug: [-1, -3, 1, -1],
    extra: (house) => {
      windTower(house, [-4, -4], 12);
      court(house);
    },
  },
];

/** A low garden wall and a shade tree in the corner of the L. */
function court(house: House): void {
  const { ctx } = house;
  for (const cell of cellsIn([-1, -3, 2, 6, -1, 6]))
    if (house.isEmpty(...cell)) house.put(cell, house.palette.base);
  for (let z = 2; z <= 6; z += 1)
    if (z !== 4) ctx.set(6, 0, z, "mud_brick_wall");
  for (let x = 3; x <= 6; x += 1) ctx.set(x, 0, 6, "mud_brick_wall");
  ctx.set(4, 0, 4, "decorated_pot");
  ctx.set(5, 0, 5, "packed_mud");
  ctx.set(5, 1, 5, "flowering_azalea");
  ctx.set(5, 0, 3, "waxed_copper_lantern[hanging=false]");
}

const SMALL = {
  beds: 2,
  fire: "hearth",
  beams: [["x", 0]],
  rug: [-1, -1, 1, 1],
} as const;

export const ruinsCottages: readonly Home[] = [
  {
    ...SMALL,
    volumes: [box([-5, -5, 5, 4], 6), cupola(0, -1, 3.5, 7)],
    trade: "cartographer",
    fireSide: "left",
  },
  {
    ...SMALL,
    volumes: [box([-5, -5, 5, 4], 6)],
    trade: "shepherd",
    fireSide: "right",
    extra: (house) => {
      windTower(house, [-3, -3], 12);
    },
  },
  {
    ...SMALL,
    volumes: [box([-4, -5, 5, 4], 7), box([-5, -3, 1, 5], 5)],
    trade: "fletcher",
    fireSide: "back",
    bedroom: 0,
  },
  {
    ...SMALL,
    volumes: [
      box([-5, -5, 5, 4], 6),
      cupola(-2, -1, 2.5, 7),
      cupola(2, -1, 2.5, 6),
    ],
    trade: "toolsmith",
    fireSide: "right",
  },
];

/** Two broken columns of an older building, left standing by the door. */
function columns(house: House): void {
  const { ctx } = house;
  for (const [x, height] of [
    [-6, 6],
    [6, 3],
  ] as const) {
    ctx.fill({ x, y: -3, z: 7, w: 1, h: 3, d: 1 }, house.palette.base);
    ctx.set(x, 0, 7, "chiseled_sandstone");
    for (let y = 1; y <= height; y += 1)
      ctx.set(x, y, 7, "quartz_pillar[axis=y]");
    ctx.set(x, height + 1, 7, "smooth_quartz_slab[type=bottom]");
  }
}

const HALL = {
  fire: "hearth",
  beds: 2,
  feast: 7,
  porthole: 7,
  rug: [-4, -4, 4, 0],
} as const;

export const ruinsHalls: readonly Home[] = [
  {
    ...HALL,
    volumes: [
      box([-8, -8, 8, 4], 7),
      box([-3, 1, 3, 6], 11),
      cupola(0, -2, 4.5, 9),
    ],
    trade: "librarian",
    second: "cartographer",
    fireSide: "left",
    beams: [
      ["z", -4],
      ["z", 4],
    ],
    extra: (house) => {
      windTower(house, [-6, -6], 15);
      columns(house);
    },
  },
  {
    ...HALL,
    volumes: [
      box([-8, -7, 8, 4], 7),
      box([-3, 1, 3, 6], 10),
      cupola(-4, -2, 3.5, 8),
      cupola(4, -2, 3.5, 8),
      cupola(0, -3, 3.5, 9),
    ],
    trade: "librarian",
    second: "cleric",
    fireSide: "right",
    beams: [
      ["z", -4],
      ["z", 4],
    ],
    extra: (house) => {
      windTower(house, [6, -5], 16);
      windTower(house, [-6, -5], 14);
      columns(house);
    },
  },
];
