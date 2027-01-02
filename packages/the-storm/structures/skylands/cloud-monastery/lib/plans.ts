/** The two monasteries: the same houses on two different cliffs of terraces. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cells, facing } from "./cells.ts";
import { courtWall, garden, gatehouse, lampPost } from "./court.ts";
import { flight, keel, lay, parapet, struts, type Terrace } from "./ground.ts";
import { founder, hall, scriptorium, type Hall } from "./hall.ts";
import { pavilion, pool } from "./retreat.ts";
import { tower } from "./tower.ts";

const MID = -7;
const LOW = -14;

const flags = (x: number, _y: number, z: number): string =>
  (x * 2 + z * 3) % 7 < 2 ? "andesite" : "polished_andesite";
const boards = (_x: number, _y: number, z: number): string =>
  z % 4 === 0 ? "dark_oak_planks" : "spruce_planks";

/** Tower out over the void, hall at the left, cells along the cliff between. */
export function overTheVoid(ctx: BuildContext): void {
  const court: Terrace = {
    y: 0,
    plans: [{ x0: -22, z0: -23, x1: 22, z1: -4 }],
    gaps: [
      { x0: 19, z0: -4, x1: 21, z1: -4 },
      { x0: 7, z0: -23, x1: 9, z1: -23 },
    ],
    paving: flags,
    parapet: "wall",
  };
  const middle: Terrace = {
    y: MID,
    plans: [
      { x0: -8, z0: -3, x1: 22, z1: 5 },
      { x0: 18, z0: 6, x1: 22, z1: 10 },
    ],
    gaps: [{ x0: 18, z0: 7, x1: 19, z1: 9 }],
    paving: flags,
    parapet: "wall",
  };
  const low: Terrace = {
    y: LOW,
    plans: [
      { x0: -7, z0: 6, x1: 11, z1: 17 },
      { x0: 12, z0: 11, x1: 13, z1: 17 },
      { x0: 0, z0: 18, x1: 8, z1: 22 },
    ],
    gaps: [{ x0: 11, z0: 7, x1: 11, z1: 9 }],
    paving: boards,
    parapet: "fence",
  };
  lay(ctx, court, 9);
  lay(ctx, middle, 10);
  lay(ctx, low, 5);
  courtWall(ctx, { x0: -22, z0: -23, x1: 22, z1: -5 }, 3);
  const house: Hall = {
    plan: { x0: -21, z0: -21, x1: -9, z1: 3 },
    doorZ: -12,
    stairZ: -12,
    libraryZ: -14,
    founderZ: -2,
  };
  scriptorium(ctx, house);
  hall(ctx, house);
  founder(ctx, { x: -12, stairZ: -2, cellX: -15, cellZ: -15 });
  cells(ctx, { x: -7, y: MID, z: -4 }, [
    "sleeper",
    "refectory",
    "leaver",
    "weaver",
  ]);
  facing(ctx, [18, MID, 22, -2], -4);
  facing(ctx, [-8, MID, -8, -2], -4);
  tower(ctx, { x: 0, z: 6, base: LOW, turns: 13, mark: 6 });
  flight(
    ctx,
    { from: [19, 0, -3], down: "front", steps: 7, wide: 3, sides: "stepped" },
    "polished_andesite_stairs",
  );
  flight(
    ctx,
    { from: [18, MID, 7], down: "left", steps: 7, wide: 3, sides: "stepped" },
    "polished_andesite_stairs",
  );
  gatehouse(ctx, 4, -23);
  garden(ctx, { x0: -5, z0: -15, x1: 6, z1: -7 }, [0, -11]);
  pavilion(ctx, 4, LOW, 19);
  pool(ctx, { x0: -5, z0: 9, x1: -2, z1: 13 }, LOW);
  keel(ctx, {
    plan: { x0: -21, z0: -8, x1: -9, z1: 3 },
    y: [MID - 2, -24],
    back: 0.55,
    taper: 0.25,
  });
  keel(ctx, {
    plan: { x0: -7, z0: -8, x1: 22, z1: 5 },
    y: [MID - 3, -19],
    back: 1,
    taper: 0.5,
  });
  keel(ctx, {
    plan: { x0: -1, z0: -8, x1: 9, z1: 15 },
    y: [LOW - 3, -26],
    back: 1.7,
    taper: 0.3,
  });
  struts(ctx, [-6, 10], [-25, -1], [LOW - 3, 13]);
  for (const t of [court, middle, low]) parapet(ctx, t, [house.plan]);
  lampPost(ctx, [17, 0, -12], -1);
  lampPost(ctx, [16, 0, -6], 1);
  lampPost(ctx, [-6, MID, 4], 1);
  lampPost(ctx, [12, MID, 4], -1);
}

/** Hall thrown out over the void, tower on the land, terraces at the right. */
export function overTheLand(ctx: BuildContext): void {
  const court: Terrace = {
    y: 0,
    plans: [
      { x0: -22, z0: -23, x1: 22, z1: -8 },
      { x0: -22, z0: -7, x1: 18, z1: -1 },
    ],
    gaps: [
      { x0: 20, z0: -8, x1: 22, z1: -8 },
      { x0: 12, z0: -23, x1: 14, z1: -23 },
    ],
    paving: flags,
    parapet: "wall",
  };
  const middle: Terrace = {
    y: MID,
    plans: [{ x0: 8, z0: 0, x1: 23, z1: 8 }],
    gaps: [
      { x0: 9, z0: 8, x1: 11, z1: 8 },
      { x0: 20, z0: 0, x1: 22, z1: 0 },
    ],
    paving: flags,
    parapet: "wall",
  };
  const low: Terrace = {
    y: LOW,
    plans: [
      { x0: 13, z0: 4, x1: 23, z1: 15 },
      { x0: 8, z0: 16, x1: 23, z1: 22 },
    ],
    gaps: [{ x0: 9, z0: 16, x1: 11, z1: 16 }],
    paving: boards,
    parapet: "fence",
  };
  lay(ctx, court, 9);
  lay(ctx, middle, 5);
  lay(ctx, low, 5);
  courtWall(ctx, { x0: -22, z0: -23, x1: 22, z1: -8 }, 3);
  const house: Hall = {
    plan: { x0: -6, z0: -14, x1: 6, z1: 11 },
    doorZ: -7,
    stairZ: -4,
    libraryZ: -8,
    founderZ: 2,
  };
  scriptorium(ctx, house);
  hall(ctx, house);
  founder(ctx, { x: 3, stairZ: 2, cellX: 0, cellZ: -11 });
  cells(ctx, { x: 7, y: MID, z: -1 }, ["leaver", "refectory"]);
  tower(ctx, { x: -20, z: -21, base: 0, turns: 8, mark: 15 });
  flight(
    ctx,
    { from: [20, 0, -7], down: "front", steps: 7, wide: 3, sides: "level" },
    "polished_andesite_stairs",
  );
  flight(
    ctx,
    { from: [9, MID, 9], down: "front", steps: 7, wide: 3, sides: "stepped" },
    "polished_andesite_stairs",
  );
  gatehouse(ctx, 9, -23);
  garden(ctx, { x0: -20, z0: -10, x1: -9, z1: -3 }, [-15, -6]);
  pavilion(ctx, 18, LOW, 18);
  pool(ctx, { x0: 15, z0: 9, x1: 19, z1: 12 }, LOW);
  keel(ctx, {
    plan: { x0: -6, z0: -8, x1: 6, z1: 11 },
    y: [MID - 2, -26],
    back: 0.95,
    taper: 0.2,
  });
  keel(ctx, {
    plan: { x0: -22, z0: -6, x1: -8, z1: -1 },
    y: [-3, -14],
    back: 0.35,
    taper: 0.4,
  });
  keel(ctx, {
    plan: { x0: 12, z0: -8, x1: 22, z1: 14 },
    y: [LOW - 3, -26],
    back: 1.9,
    taper: 0.3,
  });
  struts(ctx, [9], [-25, 0], [LOW - 3, 18]);
  struts(ctx, [16, 20], [-22, 4], [LOW - 3, 19]);
  for (const t of [court, middle, low]) parapet(ctx, t, [house.plan]);
  lampPost(ctx, [8, 0, -12], 1);
  lampPost(ctx, [-8, 0, -12], -1);
  lampPost(ctx, [22, MID, 7], -1);
}
