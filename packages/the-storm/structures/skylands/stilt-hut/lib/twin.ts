/** Two cabins on tall poles: the low one for work, the high one for sleep. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  door,
  room,
} from "@shepherdjerred/mc-build/components/skyrooms/index.ts";
import {
  gable,
  lantern,
  mastLadder,
  platform,
  porthole,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { brace, DARK, DECK, dryingRack, LEG, legs, RAIL, REED } from "./fen.ts";

const LOW = 2;
const HIGH = 6;

function workshop(ctx: BuildContext): void {
  legs(
    ctx,
    [
      [-6, 0],
      [-6, 5],
      [-1, 5],
      [-1, 0],
    ],
    LOW + 3,
  );
  platform(
    ctx,
    { x: -6, y: LOW, z: 0, w: 8, d: 7 },
    {
      deck: DECK,
      rail: RAIL,
      open: (x, z) => (x === 1 && z === 1) || (x === -3 && z === 6),
    },
  );
  legs(ctx, [[1, 6]], LOW + 1);
  // An open shed: posts, a back wall and a lean-to roof.
  ctx.fill({ x: -5, y: LOW + 1, z: 0, w: 4, h: 4, d: 1 }, "mangrove_planks");
  ctx.fill({ x: -6, y: LOW + 1, z: 1, w: 1, h: 2, d: 4 }, "mangrove_planks");
  for (let z = -1; z <= 6; z += 1) {
    const level = LOW + 5 - Math.floor((z + 1) / 4);
    const half = (z + 1) % 4 < 2 ? "top" : "bottom";
    ctx.fill(
      { x: -7, y: level, z, w: 7, h: 1, d: 1 },
      `bamboo_mosaic_slab[type=${half}]`,
    );
  }
  ctx.fill({ x: -6, y: LOW + 4, z: 0, w: 6, h: 1, d: 1 }, `${DARK}[axis=x]`);
  for (const x of [-6, -1])
    ctx.fill({ x, y: LOW + 4, z: 1, w: 1, h: 1, d: 2 }, `${DARK}[axis=z]`);
  ctx.set(-5, LOW + 1, 1, "barrel[facing=up]");
  ctx.set(-4, LOW + 1, 1, "barrel[facing=up]");
  ctx.set(-5, LOW + 2, 1, "potted_mangrove_propagule");
  ctx.set(-5, LOW + 1, 3, "crafting_table");
  ctx.set(-5, LOW + 1, 4, "grindstone[face=floor,facing=east]");
  ctx.set(-2, LOW + 1, 1, "composter[level=4]");
  lantern(ctx, [-1, LOW + 3, 2], true);
  mastLadder(ctx, { x: -3, z: 7, top: LOW, bottom: -1 }, LEG);
}

function cabin(ctx: BuildContext): void {
  legs(
    ctx,
    [
      [0, -6],
      [6, -6],
      [0, -1],
      [6, -1],
    ],
    HIGH,
  );
  brace(ctx, [6, 1, -5], [6, 5, -2]);
  brace(ctx, [1, 1, -6], [5, 5, -6]);
  const at = { x: 0, z: -6, w: 7, d: 6 };
  room(
    ctx,
    { ...at, y: HIGH + 1, h: 3 },
    { wall: "mangrove_planks", floor: DECK, post: LEG },
  );
  gable(
    ctx,
    { ...at, y: HIGH + 4 },
    { ridge: "z", kit: REED, infill: "mangrove_planks" },
  );
  porthole(ctx, [3, HIGH + 5, -1], "front");
  ctx.fill({ x: 6, y: HIGH + 2, z: -4, w: 1, h: 1, d: 2 }, "glass_pane");
  ctx.fill({ x: 2, y: HIGH + 2, z: -6, w: 3, h: 1, d: 1 }, "glass_pane");
  // A landing in front of the door, and the ladder up from the shed.
  platform(
    ctx,
    { x: 0, y: HIGH, z: 0, w: 7, d: 3 },
    { deck: DECK, rail: RAIL, open: (x, z) => z === 0 || (x === 2 && z === 2) },
  );
  for (const x of [0, 6]) ctx.set(x, HIGH + 1, 0, RAIL);
  legs(ctx, [[6, 2]], HIGH - 1);
  door(ctx, [3, HIGH + 1, -1], "front", "mangrove_door");
  ctx.fill({ x: 2, y: LOW, z: 2, w: 2, h: 1, d: 3 }, DECK);
  for (const z of [1, 5])
    ctx.fill({ x: 2, y: LOW + 1, z, w: 2, h: 1, d: 1 }, RAIL);
  ctx.fill({ x: 2, y: LOW, z: 1, w: 2, h: 1, d: 5 }, DECK);
  ctx.fill({ x: 3, y: LOW + 1, z: 2, w: 1, h: 1, d: 3 }, RAIL);
  mastLadder(ctx, { x: 2, z: 3, top: HIGH, bottom: LOW + 1 }, LEG);
  ctx.fill({ x: 1, y: LOW + 1, z: 3, w: 1, h: 1, d: 2 }, ctx.AIR);
}

function inside(ctx: BuildContext): void {
  const y = HIGH + 1;
  ctx.set(1, y, -5, "blue_bed[facing=west,part=head]");
  ctx.set(2, y, -5, "blue_bed[facing=west,part=foot]");
  ctx.set(1, y, -4, "barrel[facing=up]");
  ctx.set(1, y + 1, -4, "potted_lily_of_the_valley");
  ctx.set(5, y, -5, "chest[facing=west,type=single]");
  ctx.set(5, y, -2, "spruce_stairs[facing=east]");
  ctx.set(5, y, -3, "cartography_table");
  ctx.fill({ x: 0, y: y + 3, z: -3, w: 7, h: 1, d: 1 }, `${DARK}[axis=x]`);
  lantern(ctx, [3, y + 2, -3], true);
}

export function twinHut(ctx: BuildContext): void {
  workshop(ctx);
  cabin(ctx);
  inside(ctx);
  lantern(ctx, [6, HIGH + 2, 2], false);
  for (const x of [3, 6])
    ctx.fill({ x, y: HIGH + 1, z: 2, w: 1, h: 1, d: 1 }, RAIL);
  ctx.fill({ x: -6, y: LOW + 1, z: 6, w: 1, h: 2, d: 1 }, RAIL);
  ctx.fill({ x: -4, y: LOW + 1, z: 6, w: 1, h: 2, d: 1 }, RAIL);
  dryingRack(ctx, [-6, LOW + 3, 6], [-4, LOW + 3, 6]);
}
