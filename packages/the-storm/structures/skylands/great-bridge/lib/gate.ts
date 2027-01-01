/**
 * One gatehouse of the Broken Great Bridge: a road arch between a tall tower
 * that still stands and a low one that has been cut down to a terrace.
 */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Bounds } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  hideLights,
  lantern,
  porthole,
  variant,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { belfry, crown, spire, type Cap } from "./caps.ts";
import { masonry, type Masonry } from "./stone.ts";

/** Feet in the winch room over the arch, and in the lookout above it. */
const UPPER = 8;
const LOOKOUT = 14;

/** `hand` is 1 when the tall tower stands on the right, -1 on the left. */
export type Gate = Masonry & { hand: 1 | -1; top: number };

/** A box given for a right-handed gate, mirrored when needed. */
function side(g: Gate, [x0, y0, z0, x1, y1, z1]: Bounds): Bounds {
  const [a, b] = [x0 * g.hand, x1 * g.hand];
  return [Math.min(a, b), y0, z0, Math.max(a, b), y1, z1];
}

function footing(g: Gate): void {
  const { fill, rubble, paving, ctx } = g;
  fill([-10, -4, -5, 10, -1, 3], rubble);
  fill(
    [-3, -1, -12, 3, -1, 7],
    paving,
    (x, _y, z) => z >= -5 || ctx.noise(x * 3, z, { scale: 4, salt: 9 }) > 0.38,
  );
  g.carve([-3, 0, -12, 3, 3, -6]);
  g.carve([-2, 0, -5, 2, 5, 5]);
}

/** A sloped plinth round a tower's three outer faces. */
function plinth(g: Gate, hand: number): void {
  const { ctx, stairs } = g;
  const id = "sandstone_stairs";
  for (let u = 3; u <= 9; u += 1) {
    ctx.set(u * hand, 0, 3, stairs(id, "back"));
    ctx.set(u * hand, 0, -5, stairs(id, "front"));
  }
  for (let z = -4; z <= 2; z += 1)
    ctx.set(10 * hand, 0, z, stairs(id, hand > 0 ? "left" : "right"));
  for (const z of [-5, 3]) ctx.set(10 * hand, 0, z, "sandstone_wall");
}

function tallTower(g: Gate): void {
  const { fill, wall, paving, ctx } = g;
  const shell = side(g, [3, 0, -4, 9, g.top, 2]);
  fill(shell, wall);
  for (const [y0, y1] of [
    [0, UPPER - 2],
    [UPPER, LOOKOUT - 2],
    [LOOKOUT, g.top],
  ] as const) {
    fill(side(g, [4, y0 - 1, -3, 8, y0 - 1, 1]), paving);
    g.carve(side(g, [4, y0, -3, 8, y1, 1]));
  }
  // A corbelled course marks each floor from outside.
  for (const y of [UPPER - 1, LOOKOUT - 1]) corbel(g, y);
  for (let y = 0; y < LOOKOUT; y += 1)
    ctx.set(
      8 * g.hand,
      y,
      -3,
      ctx.mat.block("ladder", { facing: g.hand > 0 ? "west" : "east" }),
    );
  slits(g);
  plinth(g, g.hand);
}

function corbel(g: Gate, y: number): void {
  const { ctx, stairs, hand } = g;
  const id = "smooth_sandstone_stairs";
  for (let u = 4; u <= 9; u += 1) {
    ctx.set(u * hand, y, 3, stairs(id, "back", "top"));
    ctx.set(u * hand, y, -5, stairs(id, "front", "top"));
  }
  for (let z = -4; z <= 2; z += 1)
    ctx.set(10 * hand, y, z, stairs(id, hand > 0 ? "left" : "right", "top"));
}

function slits(g: Gate): void {
  const { fill } = g;
  for (const y of [2, UPPER + 1]) {
    fill(side(g, [6, y, 2, 6, y + 2, 2]), "iron_bars");
    fill(side(g, [9, y, 0, 9, y + 2, 0]), "iron_bars");
    fill(side(g, [6, y, -4, 6, y + 2, -4]), "iron_bars");
  }
}

/** The fallen tower: solid rubble inside broken walls, its top a terrace. */
function lowTower(g: Gate): void {
  const { fill, wall, rubble, paving, fallen } = g;
  fill(side(g, [-9, 0, -4, -3, UPPER - 1, 2]), (x, y, z) => {
    const face = Math.abs(x) === 9 || z === -4 || z === 2;
    if (!face && y === UPPER - 1) return paving(x, y, z);
    return face || Math.abs(x) === 3 ? wall(x, y, z) : rubble(x, y, z);
  });
  fill(
    side(g, [-9, UPPER, -4, -3, UPPER + 5, 2]),
    wall,
    (x, y, z) =>
      (Math.abs(x) === 9 || z === -4 || z === 2) &&
      y <= UPPER + 5 - fallen(x, z, 9) - Math.round((Math.abs(x) - 3) / 3),
  );
  // Never lower than a wall that stops somebody walking.
  fill(
    side(g, [-9, UPPER, -4, -3, UPPER, 2]),
    wall,
    (x, _y, z) => Math.abs(x) === 9 || z === -4 || z === 2,
  );
  fill(side(g, [-9, UPPER + 1, -4, -9, UPPER + 2, -4]), wall);
  // Stones of the fallen storey, still lying where they landed.
  for (const [x, z, tall] of [
    [-7, -2, 1],
    [-6, -2, 0],
    [-7, 0, 0],
  ] as const)
    fill(side(g, [x, UPPER, z, x, UPPER + tall, z]), rubble);
  plinth(g, -g.hand);
}

function inArch(x: number, y: number): boolean {
  return Math.abs(x) <= 2 && y <= (Math.abs(x) <= 1 ? 6 : 5);
}

/** The road arch, its two pilasters and the remains of the portcullis. */
function arch(g: Gate): void {
  const { ctx, fill, wall, stairs } = g;
  fill([-3, 0, -5, 3, UPPER - 1, 3], wall, (x, y) => !inArch(x, y));
  for (const z of [-5, 3])
    fill(
      [-3, 5, z, 3, 7, z],
      "stone_bricks",
      (x, y) =>
        !inArch(x, y) && (inArch(x, y - 1) || inArch(x - Math.sign(x), y)),
    );
  for (const x of [-3, 3]) {
    fill([x, 0, 4, x, UPPER, 4], wall);
    ctx.set(x, UPPER + 1, 4, stairs("sandstone_stairs", "back"));
    fill([x, 0, -6, x, UPPER - 3, -6], wall);
    ctx.set(x, UPPER - 2, -6, stairs("sandstone_stairs", "front"));
  }
  fill([-2, 5, 1, 2, 6, 1], "iron_bars", (x, y) => inArch(x, y));
  for (const x of [-1, 1]) ctx.set(x * g.hand, 4, 1, "iron_bars");
  lantern(ctx, [0, 6, -2], true);
}

/** The winch room over the arch. Its roof fell toward the low tower. */
function winchRoom(g: Gate): void {
  const { ctx, fill, wall, paving, fallen, hand } = g;
  const roof = UPPER + 5;
  g.carve([-3, UPPER, -5, 3, roof, 3]);
  fill([-2, UPPER - 1, -4, 2, UPPER - 1, 2], paving);
  const height = (x: number, z: number): number => {
    const lost = Math.max(0, 3 - x * hand) * 0.5;
    return z > 2
      ? roof
      : Math.max(UPPER + 1, roof - Math.round(lost) - fallen(x, z, 3));
  };
  fill(
    [-3, UPPER, -5, 3, roof, 3],
    wall,
    (x, y, z) =>
      (Math.abs(x) === 3 || z === -5 || z === 3) && y <= height(x, z),
  );
  fill(
    [-2, roof, -4, 2, roof, 2],
    "cut_sandstone_slab",
    (x, _y, z) => x * hand > ctx.noise(z * 3, 4, { scale: 4, salt: 5 }) * 4 - 1,
  );
  for (const x of [-3, 3]) g.carve([x, UPPER, -1, x, UPPER + 1, -1]);
  porthole(ctx, [0, UPPER + 2, 3], "z");
  winch(g);
}

function winch(g: Gate): void {
  const { ctx, mat, hand } = g;
  const [head, foot] = hand > 0 ? [2, 1] : [-1, -2];
  for (const x of [-2, 2]) {
    ctx.set(x, UPPER, 1, "spruce_fence");
    ctx.set(x, UPPER + 1, 1, "stripped_spruce_wood");
  }
  for (let x = -1; x <= 1; x += 1)
    ctx.set(x, UPPER + 1, 1, mat.axis("stripped_spruce_log", "x"));
  for (const x of [-1, 1]) ctx.set(x, UPPER, 1, mat.axis("iron_chain", "y"));
  // Whoever winds it now sleeps beside it.
  for (const [x, part] of [
    [head, "head"],
    [foot, "foot"],
  ] as const)
    ctx.set(x, UPPER, -4, mat.block("brown_bed", { facing: "east", part }));
  ctx.set(-hand * 2, UPPER, -4, "barrel");
  lantern(ctx, [-hand * 2, UPPER + 1, -4], false);
}

/** Where the toll was paid: a counter across the room, facing the road. */
function tollRoom(g: Gate): void {
  const { ctx, fill, mat, hand, stairs } = g;
  g.carve(side(g, [3, 0, -1, 3, 1, -1]));
  fill(side(g, [6, 0, -1, 6, 0, 1]), "spruce_planks");
  ctx.set(6 * hand, 0, 1, "spruce_planks");
  ctx.set(6 * hand, 1, 1, mat.block("decorated_pot", { facing: "south" }));
  ctx.set(6 * hand, 1, -1, "brown_candle");
  ctx.set(8 * hand, 0, 0, stairs("spruce_stairs", hand > 0 ? "right" : "left"));
  ctx.set(8 * hand, 0, 1, "barrel");
  ctx.set(8 * hand, 1, 1, "barrel");
  lantern(ctx, [5 * hand, UPPER - 2, 0], true);
  lantern(ctx, [6 * hand, LOOKOUT - 2, -1], true);
  ctx.set(6 * hand, UPPER, 1, "chiseled_bookshelf");
  ctx.set(7 * hand, UPPER, 1, "cartography_table");
}

/** Each with the height it adds to the tower's last storey. */
const CAPS: readonly { cap: Cap; rise: number }[] = [
  { cap: spire, rise: 3 },
  { cap: crown, rise: 7 },
  { cap: belfry, rise: 3 },
];

export function gatehouse(ctx: BuildContext): void {
  const { cap, rise } = variant(ctx, CAPS);
  const hand = ctx.rng() < 0.5 ? 1 : -1;
  const top = LOOKOUT + rise + Math.floor(ctx.rng() * 3);
  const g: Gate = { ...masonry(ctx), hand, top };
  footing(g);
  arch(g);
  lowTower(g);
  tallTower(g);
  winchRoom(g);
  tollRoom(g);
  cap(g, 6 * hand);
  hideLights(ctx, [-11, 0, -12, 11, top + 12, 7]);
}
