/** Lines every room, so that none of them touches the rock outside. */
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import type { Hollow, Space } from "./dig.ts";
import { LIVE, type Timber } from "./timber.ts";

type Lining = { floor: Material; wall: Material; roof: Material };

function linings({ mat, earth, leaves }: Timber): Record<Space, Lining> {
  const heartwood = mat.noise(
    [
      [LIVE, 7],
      ["stripped_oak_wood", 3],
      ["resin_block", 1],
    ],
    { scale: 2 },
  );
  const flesh = mat.noise(
    [
      ["stripped_mangrove_wood", 6],
      ["mangrove_wood", 2],
      ["resin_block", 2],
    ],
    { scale: 3 },
  );
  const trodden = mat.noise(
    [
      ["packed_mud", 5],
      ["mud_bricks", 3],
    ],
    { scale: 3 },
  );
  return {
    sap: {
      floor: mat.noise([
        ["mud_bricks", 6],
        ["resin_bricks", 1],
      ]),
      wall: heartwood,
      roof: "oak_wood",
    },
    nursery: {
      floor: mat.noise(
        [
          ["moss_block", 5],
          ["green_terracotta", 1],
        ],
        { scale: 2 },
      ),
      wall: mat.noise(
        [
          ["muddy_mangrove_roots", 5],
          ["moss_block", 3],
          ["packed_mud", 2],
        ],
        { scale: 3 },
      ),
      roof: mat.noise(
        [
          [leaves("azalea_leaves"), 4],
          [leaves("flowering_azalea_leaves"), 1],
        ],
        { scale: 2 },
      ),
    },
    fungus: {
      floor: mat.noise(
        [
          ["dark_oak_planks", 3],
          ["brown_mushroom_block", 2],
        ],
        { scale: 3 },
      ),
      wall: mat.noise(
        [
          ["dark_oak_wood", 5],
          ["brown_terracotta", 3],
          ["brown_mushroom_block", 2],
        ],
        { scale: 3 },
      ),
      roof: "dark_oak_wood",
    },
    well: { floor: LIVE, wall: heartwood, roof: LIVE },
    way: { floor: trodden, wall: earth, roof: earth },
    burrow: {
      floor: "packed_mud",
      wall: "muddy_mangrove_roots",
      roof: "muddy_mangrove_roots",
    },
    cavern: { floor: trodden, wall: earth, roof: earth },
    heart: { floor: "stripped_mangrove_wood", wall: flesh, roof: flesh },
  };
}

const AROUND = [...cellsIn([-2, -2, -2, 2, 2, 2])];
const SIDES = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;

/** The lining of a closed cell beside a room, or nothing away from them. */
function liningOf(
  looks: Record<Space, Lining>,
  { at }: Hollow,
  [x, y, z]: readonly [number, number, number],
): Material | undefined {
  const above = at(x, y + 1, z);
  if (above !== undefined) return looks[above].floor;
  const below = at(x, y - 1, z);
  if (below !== undefined) return looks[below].roof;
  for (const [dx, dz] of SIDES) {
    const beside = at(x + dx, y, z + dz);
    if (beside !== undefined) return looks[beside].wall;
  }
  const near = AROUND.some(
    ([dx, dy, dz]) => at(x + dx, y + dy, z + dz) !== undefined,
  );
  return near ? "packed_mud" : undefined;
}

/** Between the rooms and the heart everything is solid root and earth. */
const inCore = (x: number, y: number, z: number): boolean =>
  y < -3 && y > -31 && Math.hypot(x, z) < 21.5;

export function lineRooms(t: Timber, hollow: Hollow): void {
  const { ctx, earth } = t;
  const looks = linings(t);
  for (const [x, y, z] of cellsIn([-24, -40, -24, 24, -1, 24])) {
    if (hollow.at(x, y, z) !== undefined) {
      ctx.set(x, y, z, ctx.AIR);
      continue;
    }
    const lining = liningOf(looks, hollow, [x, y, z]);
    if (lining !== undefined) ctx.set(x, y, z, lining);
    else if (inCore(x, y, z)) ctx.set(x, y, z, earth);
  }
}
