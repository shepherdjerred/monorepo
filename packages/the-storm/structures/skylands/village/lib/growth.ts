/**
 * Jungle and swamp villages: round huts on stilts, red mangrove under broad
 * bamboo tents, each with a tuft of living leaves growing out of its peak.
 */
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Home } from "./home.ts";
import type { House, Opening, Volume } from "./house.ts";
import { keyOf } from "./frame.ts";
import { cone, gable, type Plot } from "./roofs.ts";
import type { Style } from "./style.ts";
import { lantern } from "./pieces.ts";
import { pane, topOf } from "./trim.ts";

export function growth(ctx: BuildContext): Style {
  const { mat } = ctx;
  const thatch = mat.noise(
    [
      ["bamboo_mosaic", 6],
      ["bamboo_planks", 5],
      ["moss_block", 1],
    ],
    { scale: 2 },
  );
  return {
    relief: 0,
    floor: 2,
    stilts: true,
    palette: {
      base: mat.noise(
        [
          ["mud_bricks", 5],
          ["packed_mud", 3],
          ["mossy_cobblestone", 2],
        ],
        { scale: 2 },
      ),
      wall: "mangrove_planks",
      gable: "mangrove_planks",
      post: "jungle_log",
      beam: "stripped_jungle_log",
      floors: ["jungle_planks", "bamboo_mosaic"],
      planks: "jungle_planks",
      stairs: "jungle_stairs",
      slab: "jungle_slab",
      fence: "jungle_fence",
      door: "jungle_door",
      trapdoor: "bamboo_trapdoor",
      shelf: "bamboo_shelf",
      glass: "glass_pane",
      stone: "mud_bricks",
      stoneStairs: "mud_brick_stairs",
      stoneWall: "mud_brick_wall",
      roof: {
        full: thatch,
        stairs: "bamboo_mosaic_stairs",
        slab: "bamboo_mosaic_slab",
      },
      trim: {
        full: "jungle_planks",
        stairs: "jungle_stairs",
        slab: "jungle_slab",
      },
      bed: "green",
      rug: ["brown", "green"],
      pot: "potted_fern",
    },
    window: (house, opening) => {
      pane(house, opening);
      awning(house, opening);
    },
    doorway: (house, { sheet, u }) => {
      house.put(sheet.at(u, 2, 0), house.palette.glass);
      // Two lamps hang from the ends of a beam over the steps.
      for (const side of [-1, 1]) {
        // The wall may come forward beside the door.
        if (!house.isEmpty(...sheet.at(u + side, 2, 1))) continue;
        house.put(
          sheet.at(u + side, 3, 1),
          mat.axis("stripped_jungle_log", "z"),
        );
        lantern(house, sheet.at(u + side, 2, 1), true);
      }
    },
    finish: (house) => {
      for (const volume of house.volumes)
        if (volume.round === true) crown(house, volume);
      roots(house);
      cornerLights(house);
    },
  };
}

/** Green glass in every other step of the slanting walls. */
function cornerLights(house: House): void {
  const runs = house.runs().filter((run) => run.length < 3);
  for (const { sheet } of runs) {
    const [x, , z] = sheet.at(0, 0, 0);
    if (x % 2 !== 0 || house.solid.has(keyOf(x, z))) continue;
    if (x === house.door.x && z === house.door.z) continue;
    for (const v of [1, 2]) house.put(sheet.at(0, v, 0), "green_stained_glass");
  }
}

/** A lattice propped open over the window, and a fern on the sill. */
function awning(house: House, { sheet, u }: Opening): void {
  const { mat } = house.ctx;
  const facing = mat.facing(sheet.dir);
  const { trapdoor, slab } = house.palette;
  const put = (v: number, block: string): void => {
    const cell = sheet.at(u, v, 1);
    if (house.isEmpty(...cell)) house.put(cell, block);
  };
  put(3, mat.block(trapdoor, { facing, half: "top", open: "false" }));
  put(0, mat.block(slab, { type: "top" }));
  put(1, "potted_fern");
}

/** The living tuft on the peak: this style's own mark. */
function crown(house: House, { plot }: Volume): void {
  const { ctx } = house;
  const [x0, z0, x1, z1] = plot;
  const x = Math.round((x0 + x1) / 2);
  const z = Math.round((z0 + z1) / 2);
  const y = topOf(house, x, z);
  /** Leaves lie on whatever part of the peak is under them. */
  const leaf = (dx: number, dy: number, dz: number): void => {
    if (!house.isEmpty(x + dx, y + dy, z + dz)) return;
    const flowers = (dx + dy + dz + y) % 3 === 0;
    const id = flowers ? "flowering_azalea_leaves" : "azalea_leaves";
    ctx.set(x + dx, y + dy, z + dz, `${id}[persistent=true]`);
  };
  for (let dx = -3; dx <= 3; dx += 1)
    for (let dz = -3; dz <= 3; dz += 1) {
      const r = Math.hypot(dx, dz) + ctx.noise(dx, dz, { scale: 1, salt: y });
      const surface = topOf(house, x + dx, z + dz) - y;
      if (r >= 2.9) continue;
      // A round head over the point of the roof, and a skirt around it.
      const far = Math.hypot(dx, dz);
      const head = far < 1.1 ? 1 : 0;
      const top = far < 1.5 ? Math.max(head, surface + 1) : surface + 1;
      for (let dy = surface + 1; dy <= top; dy += 1) leaf(dx, dy, dz);
    }
}

/** Mangrove roots round some of the stilts. */
function roots(house: House): void {
  const { ctx } = house;
  for (const [x, z] of house.cells((a, b) => house.isRim(a, b))) {
    if (!house.isEmpty(x, 0, z) || z > house.door.z - 2) continue;
    if (ctx.noise(x, z, { scale: 2, octaves: 1, salt: 5 }) < 0.55) continue;
    ctx.set(x, 0, z, "muddy_mangrove_roots");
  }
}

const hut = (plot: Plot, rise: number, eave = 7): Volume => ({
  plot,
  round: true,
  roof: cone(plot, { eave, rise, power: 1.2, over: 1.6, thick: 1.7 }),
});

export const growthHouses: readonly Home[] = [
  {
    // One broad round house.
    volumes: [hut([-5, -6, 5, 4], 8)],
    trade: "cleric",
    beds: 3,
    fire: "stove",
    beams: [
      ["x", -1],
      ["z", 0],
    ],
    rug: [-1, -2, 1, 1],
  },
  {
    // A round house with a round bedroom behind its shoulder.
    volumes: [hut([-6, -4, 2, 4], 7), hut([0, -6, 6, 0], 5)],
    trade: "fisherman",
    beds: 3,
    fire: "stove",
    beams: [
      ["z", -2],
      ["x", -3],
    ],
    rug: [-3, -1, -1, 1],
  },
  {
    // A long house, rounded at both ends.
    volumes: [
      {
        plot: [-3, -4, 3, 4],
        roof: gable([-3, -4, 3, 4], {
          ridge: "x",
          eave: 7,
          rise: 6.5,
          power: 1.2,
          over: 1.6,
          verge: 0,
          thick: 1.7,
        }),
      },
      hut([-6, -4, 2, 4], 7),
      hut([-2, -4, 6, 4], 7),
    ],
    trade: "fletcher",
    beds: 3,
    fire: "stove",
    beams: [
      ["z", -2],
      ["z", 2],
    ],
    table: [0, 0],
    rug: [-2, -1, 2, 1],
  },
  {
    // Two tents, one riding on the other.
    volumes: [
      hut([-5, -6, 5, 4], 4.5),
      {
        plot: [-3, -4, 3, 2],
        round: true,
        crown: true,
        roof: cone([-3, -4, 3, 2], {
          eave: 10.6,
          rise: 5,
          power: 1.2,
          over: 1,
          thick: 1.7,
        }),
      },
    ],
    trade: "librarian",
    beds: 3,
    fire: "stove",
    beams: [["x", -1]],
    rug: [-1, -2, 1, 1],
  },
];

export const growthCottages: readonly Home[] = (
  [
    ["shepherd", 7, [-4, -5, 4, 3]],
    ["leatherworker", 8.5, [-4, -5, 4, 3]],
    ["butcher", 6, [-5, -5, 3, 3]],
    ["mason", 7, [-3, -5, 5, 3]],
  ] as const
).map(([trade, rise, plot], i): Home => ({
  volumes:
    i < 2
      ? [hut(plot, rise)]
      : [hut(plot, rise), hut(i === 2 ? [1, -3, 5, 1] : [-5, -3, -1, 1], 4)],
  trade,
  beds: 2,
  fire: "stove",
  beams: [["x", -1]],
  rug: [-1, -2, 1, 0],
}));

/** A gabled porch roof over the door, with room for the porthole. */
const dormer = (front: number): Volume => ({
  plot: [-3, front - 4, 3, front],
  ridge: "z",
  roof: gable([-3, front - 4, 3, front], {
    ridge: "z",
    eave: 9,
    rise: 5,
    over: 1,
    thick: 1.7,
  }),
});

/** The tree the hall was built round, its crown over the roof. */
function greatTree(house: House): void {
  const { ctx } = house;
  const [hx, hz] = house.heart;
  const x = Math.round(hx);
  const z = Math.round(hz);
  const top = topOf(house, x, z) + 5;
  for (const [dx, dz] of TRUNK) {
    const reach = dx === 0 && dz === 0 ? top : top - 2;
    for (let y = -3; y <= reach; y += 1)
      ctx.set(x + dx, y, z + dz, "jungle_log[axis=y]");
  }
  for (const [cx, cy, cz] of cellsIn([-8, -3, -8, 8, 4, 8])) {
    const wave = ctx.noise(cx, cz, { scale: 3, octaves: 2, salt: 7 });
    const inside = Math.hypot(cx, cy * 2.1, cz) < 4.6 + wave * 2.4;
    if (!inside || !house.isEmpty(x + cx, top + cy, z + cz)) continue;
    const id = (cx * 3 + cy + cz * 5) % 7 === 0 ? "flowering_azalea" : "jungle";
    ctx.set(x + cx, top + cy, z + cz, `${id}_leaves[persistent=true]`);
  }
}

const TRUNK = [
  [0, 0],
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;

const HALL = {
  fire: "stove",
  beds: 2,
  porthole: 10,
  table: [2, 2],
  rug: [-3, -4, 3, 3],
  extra: greatTree,
} as const;

export const growthHalls: readonly Home[] = [
  {
    ...HALL,
    volumes: [hut([-7, -8, 7, 6], 9), dormer(6)],
    trade: "cartographer",
    second: "librarian",
    beams: [
      ["x", -4],
      ["x", 2],
    ],
  },
  {
    ...HALL,
    volumes: [hut([-7, -7, 5, 5], 8), hut([0, -8, 8, 0], 6), dormer(5)],
    trade: "cleric",
    second: "librarian",
    beams: [
      ["x", -4],
      ["x", 2],
    ],
  },
];
