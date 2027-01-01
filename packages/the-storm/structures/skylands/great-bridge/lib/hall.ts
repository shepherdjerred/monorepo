/**
 * The round hall on the bridge's middle pier: eight columns under a broken
 * copper dome, and the builders' chamber sunk into the pier below the road.
 */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  hideLights,
  lantern,
  porthole,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { masonry, type Masonry } from "./stone.ts";

type Hall = Masonry & { broken: number; lost: number };

/** Ring of the columns, height of their capitals, floor of the chamber. */
const RING = 7;
const HEAD = 8;
const DEEP = -7;
const COPPER = "waxed_oxidized_cut_copper";
const ROOM = 5.3;

const COLUMNS = Array.from({ length: 8 }, (_, k) => {
  const a = ((k + 0.5) * Math.PI) / 4;
  return [
    Math.round(Math.cos(a) * RING),
    Math.round(Math.sin(a) * RING),
  ] as const;
});

/** 1 on the side the dome fell from, -1 on the side that still stands. */
function lean(h: Hall, x: number, z: number): number {
  const r = Math.hypot(x, z);
  return r < 0.5 ? 0 : (x * Math.cos(h.broken) + z * Math.sin(h.broken)) / r;
}
const survives = (h: Hall, x: number, z: number, most: number): boolean =>
  lean(h, x, z) <
  most + (h.ctx.noise(x * 3, z * 3, { scale: 5, salt: 7 }) - 0.5) * 0.9;

function floor(h: Hall): void {
  const { ctx, fill, paving, rubble } = h;
  fill([-8, 0, -8, 8, 4, 8], ctx.AIR, (x, _y, z) => Math.hypot(x, z) < 8.2);
  fill(
    [-8, -1, -8, 8, -1, 8],
    (x, y, z) => {
      const r = Math.hypot(x, z);
      const star = Math.abs(x) === Math.abs(z) || x === 0 || z === 0;
      return Math.abs(r - 5) < 0.55 || (star && r < 5)
        ? "cut_sandstone"
        : paving(x, y, z);
    },
    (x, _y, z) => Math.hypot(x, z) < 8.2,
  );
  // The pier's own rock round the chamber, so the piece stands by itself.
  fill(
    [-7, DEEP - 2, -7, 7, -2, 7],
    rubble,
    (x, _y, z) => Math.hypot(x, z) < 7.3,
  );
}

function columns(h: Hall): void {
  const { ctx, fill, wall } = h;
  for (const [x, z] of COLUMNS) {
    const whole = survives(h, x, z, 0.35);
    const top = whole ? HEAD - 1 : 1 + Math.floor(ctx.rng() * 5);
    for (const [dx, dz] of [
      [0, 0],
      [Math.sign(x), 0],
      [0, Math.sign(z)],
    ] as const)
      ctx.set(
        x + dx,
        0,
        z + dz,
        dx === 0 && dz === 0 ? "cut_sandstone" : "smooth_sandstone_slab",
      );
    fill([x, 0, z, x, top, z], (a, y, b) =>
      y === 1 || y === HEAD - 1 ? "stone_bricks" : wall(a, y + 2, b),
    );
    if (!whole) ctx.set(x, top + 1, z, "sandstone_slab");
  }
}

const onRing = (r: number, x: number, z: number): boolean =>
  Math.abs(Math.hypot(x, z) - r) < 0.8;

/** The ring of stone the columns carry, and what is left of the dome. */
function dome(h: Hall): void {
  const { fill, lost } = h;
  const inner = (x: number, z: number): boolean => survives(h, x, z, 0.3);
  fill(
    [-9, HEAD, -9, 9, HEAD, 9],
    "stone_bricks",
    (x, _y, z) => onRing(RING + 0.2, x, z) && inner(x, z),
  );
  fill([-9, HEAD + 1, -9, 9, HEAD + 1, 9], "cut_sandstone", (x, _y, z) => {
    const r = Math.hypot(x, z);
    return r > RING - 0.8 && r < RING + 1.7 && inner(x, z);
  });
  const shell = (x: number, y: number, z: number): boolean => {
    const r = Math.hypot(x, (y - HEAD - 1.5) * 1.15, z);
    return r > RING - 0.75 && r < RING + 0.5;
  };
  fill(
    [-9, HEAD + 2, -9, 9, HEAD + 8, 9],
    (x, _y, z) => (rib(x, z) ? "cut_sandstone" : COPPER),
    (x, y, z) => shell(x, y, z) && survives(h, x, z, lost - (y - HEAD) * 0.05),
  );
  for (let pass = 0; pass < 3; pass += 1) prune(h);
}
/** Drops dome blocks that only hang on by a corner. */
function prune({ ctx }: Hall): void {
  for (const [x, y, z] of cellsIn([-9, HEAD + 2, -9, 9, HEAD + 8, 9])) {
    const held = [
      [x + 1, y, z],
      [x - 1, y, z],
      [x, y + 1, z],
      [x, y - 1, z],
      [x, y, z + 1],
      [x, y, z - 1],
    ] as const;
    const count = held.filter(([a, b, c]) => solid(ctx.get(a, b, c))).length;
    if (count < 2 && solid(ctx.get(x, y, z))) ctx.set(x, y, z, ctx.KEEP);
  }
}
const solid = (state: string): boolean => !/air$|keep$/u.test(state);
const rib = (x: number, z: number): boolean => {
  const a = Math.abs(x);
  const b = Math.abs(z);
  return a < 1 || b < 1 || Math.abs(a - b) < 1;
};

/** The way down: a flight of seven along the wall, railed on three sides. */
function flight(h: Hall): void {
  const { ctx, fill, stairs } = h;
  for (let k = 0; k < 7; k += 1) {
    const x = k - 3;
    for (const z of [3, 4]) {
      h.carve([x, -k - 1, z, x, 2, z]);
      ctx.set(x, -k - 1, z, stairs("stone_brick_stairs", "left"));
      if (k < 6) fill([x, DEEP, z, x, -k - 2, z], "stone_bricks");
    }
  }
  const rail = "sandstone_wall";
  fill([-3, 0, 2, 4, 0, 2], rail);
  fill([-3, 0, 5, 4, 0, 5], rail);
  fill([4, 0, 3, 4, 0, 4], rail);
  for (const z of [2, 5]) {
    ctx.set(-3, 0, z, "cut_sandstone");
    lantern(ctx, [-3, 1, z], false);
  }
}

const inRoom = (x: number, _y: number, z: number): boolean =>
  Math.hypot(x, z) < ROOM;

/** The builders' chamber: their plan table, and what they kept safe. */
function chamber(h: Hall): void {
  const { ctx, mat, fill } = h;
  fill([-6, DEEP - 1, -6, 6, DEEP - 1, 6], "polished_andesite", inRoom);
  fill([-6, DEEP, -6, 6, -2, 6], ctx.AIR, inRoom);
  fill(
    [-7, DEEP, -7, 7, -2, 7],
    h.wall,
    (x, _y, z) => Math.hypot(x, z) >= ROOM && Math.hypot(x, z) < ROOM + 1.1,
  );
  fill([-1, DEEP, -5, 1, DEEP, -4], "cut_sandstone");
  for (const x of [-2, 2]) {
    fill([x, DEEP, -4, x, -3, -4], "stone_bricks");
    ctx.set(x, -2, -4, "chiseled_sandstone");
  }
  ctx.set(0, DEEP + 1, -4, mat.block("vault", { facing: "south" }));
  for (const x of [-1, 1]) lantern(ctx, [x, DEEP + 1, -4], false);
  h.carve([6, -5, -1, 9, -3, 1]);
  porthole(ctx, [7, -4, 0], "x", "glass");
  ctx.set(-4, DEEP, -1, "cartography_table");
  ctx.set(-4, DEEP, 0, "barrel");
  ctx.set(-4, DEEP + 1, 0, "white_candle");
  ctx.set(-4, DEEP, 1, mat.block("decorated_pot", { facing: "east" }));
  lantern(ctx, [0, -2, 0], true);
}

/** A great lamp on a pillar, still lit, where the roads met. */
function lamp(h: Hall): void {
  const { ctx, mat, fill } = h;
  fill([-1, 0, -2, 1, 0, 0], "cut_sandstone");
  fill([0, 1, -1, 0, 4, -1], mat.axis("quartz_pillar", "y"));
  ctx.set(0, 5, -1, "waxed_cut_copper");
  ctx.set(0, 6, -1, "ochre_froglight");
  ctx.set(0, 7, -1, "waxed_cut_copper");
  for (const [x, z, facing] of [
    [1, -1, "west"],
    [-1, -1, "east"],
    [0, 0, "north"],
    [0, -2, "south"],
  ] as const)
    ctx.set(
      x,
      6,
      z,
      mat.block("waxed_copper_trapdoor", {
        facing,
        half: "bottom",
        open: "true",
      }),
    );
  ctx.set(0, 8, -1, mat.block("lightning_rod", { facing: "up" }));
}

/** Blocks of the dome where they hit the floor, clear of the way down. */
function debris(h: Hall): void {
  const { ctx } = h;
  for (let k = 0; k < 7; k += 1) {
    const a = h.broken + (ctx.rng() - 0.5) * 1.4;
    const r = 3 + ctx.rng() * 3;
    const x = Math.round(Math.cos(a) * r);
    const z = Math.round(Math.sin(a) * r);
    if ((z > 0 && Math.abs(x) < 6) || ctx.get(x, 0, z) !== ctx.AIR) continue;
    ctx.set(
      x,
      0,
      z,
      k % 2 === 0 ? "cut_sandstone_slab" : "waxed_oxidized_cut_copper_slab",
    );
  }
}

export function roundHall(ctx: BuildContext): void {
  const broken = ctx.rng() * Math.PI * 2;
  const h: Hall = { ...masonry(ctx), broken, lost: 0.1 + ctx.rng() * 0.25 };
  floor(h);
  chamber(h);
  columns(h);
  dome(h);
  flight(h);
  lamp(h);
  debris(h);
  hideLights(ctx, [-10, -9, -10, 10, 18, 10]);
}
