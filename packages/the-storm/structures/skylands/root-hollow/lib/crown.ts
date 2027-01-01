/** What is left of the tree above ground: three different endings. */
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import { porthole } from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import type { Crown } from "./plan.ts";
import { BARK, WOOD, bearing, polar, type Timber } from "./timber.ts";

const TOP = 33;
const FRONT = 180;

/** Outside radius of the trunk: wide at the foot, fluted all the way up. */
const girth = (y: number, b: number): number =>
  12.4 +
  4.6 * Math.exp(-y / 5) +
  Math.cos(((b + y * 2) * 7 * Math.PI) / 180) * (0.9 + 0.7 * Math.exp(-y / 6));
const shellOf = (y: number): number => 2.2 + 1.4 * Math.exp(-y / 6);

/** Degrees between two bearings. */
const apart = (a: number, b: number): number =>
  Math.abs(((a - b + 540) % 360) - 180);

/** Height of the torn rim at a bearing: shards, with one side gone. */
function rimOf({ ctx }: Timber, low: number, high: number) {
  return (b: number): number => {
    const [x, z] = polar(b, 40);
    const wave = ctx.noise(x, z, { scale: 17, octaves: 2, salt: 5 });
    const shard = ctx.noise(x * 3, z * 3, { scale: 9, salt: 6 });
    return low + (high - low) * Math.min(1, wave * 1.5 - 0.25) + shard * 5;
  };
}

type Skin = (x: number, y: number, z: number, depth: number) => string;

/** Bark outside, pale wood inside, sap glowing in the deepest cracks. */
function skinOf({ ctx }: Timber): Skin {
  /** Dark inside, so the torn white edge stands out against it. */
  const lining = (x: number, y: number, z: number): string => {
    const sap = ctx.noise(bearing(x, z) * 1.5, y, { scale: 7, salt: 10 });
    if (sap > 0.7) return "shroomlight";
    return sap > 0.62 ? "resin_block" : "dark_oak_wood";
  };
  return (x, y, z, depth) => {
    if (depth > 1.3) return lining(x, y, z);
    const b = bearing(x, z);
    const groove = Math.cos(((b + y * 2) * 7 * Math.PI) / 180) < -0.86;
    const bare = ctx.noise(b, y, { scale: 14, octaves: 2, salt: 8 }) < 0.64;
    if (!groove) return bare ? WOOD : BARK;
    const sap = ctx.noise(b * 2, y, { scale: 6, salt: 9 });
    if (sap > 0.62) return "shroomlight";
    return sap > 0.5 ? "resin_block" : BARK;
  };
}

/** The trunk up to a height that may differ with the bearing. */
function trunk(t: Timber, rim: (b: number) => number): void {
  const skin = skinOf(t);
  for (const [x, y, z] of cellsIn([-20, 0, -20, 20, TOP, 20])) {
    const b = bearing(x, z);
    const depth = girth(y, b) - Math.hypot(x, z);
    if (depth < 0 || y > rim(b)) continue;
    t.ctx.set(x, y, z, depth < shellOf(y) ? skin(x, y, z, depth) : t.ctx.AIR);
  }
}

/** Roots that run out from the foot and dive into the ground. */
function buttresses({ ctx, root }: Timber): void {
  for (let k = 0; k < 9; k += 1) {
    const b = FRONT + 32 + k * 37 + (ctx.rng() - 0.5) * 10;
    const [x0, z0] = polar(b, 13);
    const [x1, z1] = polar(b + (ctx.rng() - 0.5) * 26, 22.3);
    const high = 4 + ctx.rng() * 4;
    root({
      from: [x0, high, z0],
      to: [x1, -1, z1],
      thick: [2.3, 0.9],
      bend: [0, -high * 0.22, 0],
    });
  }
}

/** The way in: a tear in the front, and the Skywrights' window at the back. */
function openings(t: Timber): void {
  const { ctx, carve, fill } = t;
  fill(
    [-3, 0, 9, 3, 8, 21],
    ctx.AIR,
    (x, y) => Math.abs(x) < 3.4 - Math.max(0, y - 3) * 0.55,
  );
  carve([-1, 3, -19, 1, 5, -9]);
  fill([-2, 2, -14, 2, 6, -12], WOOD, (x, y, z) => {
    const edge = Math.max(Math.abs(x), Math.abs(y - 4));
    return edge > 1.5 ? z < -11 : z === -13;
  });
  porthole(ctx, [0, 4, -13], "z", "glass");
}

/** A torn stump: one wall still stands nearly whole, the other is gone. */
function stump(t: Timber): void {
  const tall = 40 + t.ctx.rng() * 70;
  const edge = rimOf(t, 13, 24);
  trunk(t, (b) => {
    const side = Math.cos((apart(b, tall) * Math.PI) / 180);
    return Math.min(TOP, edge(b) + side * 9);
  });
}

/** Great roots rise round a low ring and close over it like a hand. */
function claw(t: Timber): void {
  const { ctx, root, ball, berries } = t;
  const edge = rimOf(t, 6, 10);
  trunk(t, edge);
  const count = 7;
  for (let k = 0; k < count; k += 1) {
    const b = FRONT + ((k + 0.5) * 360) / count;
    const high = 28 + ((k * 3) % 4) + ctx.rng() * 1.5;
    const [x0, z0] = polar(b, 14);
    const [x1, z1] = polar(b + 8, 20);
    const [x2, z2] = polar(b + 22, 8.5);
    root({ from: [x0, -1, z0], to: [x1, 15, z1], thick: [3.2, 2.5] });
    const [bx, bz] = polar(b + 14, 4);
    root({
      from: [x1, 15, z1],
      to: [x2, high, z2],
      thick: [2.5, 1],
      bend: [bx, 2, bz],
    });
    const tip = [Math.round(x2), Math.round(high) - 1, Math.round(z2)] as const;
    ball(tip, 1.3, "shroomlight");
    berries([tip[0], tip[1] - 2, tip[2]], 3 + Math.floor(ctx.rng() * 4));
  }
}

/** Split by lightning: two halves lean apart, and sky shows between them. */
function split(t: Timber): void {
  const { ctx } = t;
  const skin = skinOf(t);
  const edge = rimOf(t, 24, 34);
  trunk(t, () => 5);
  for (const [x, y, z] of cellsIn([-23, 4, -20, 23, TOP, 20])) {
    const half = x < 0 ? -1 : 1;
    const lean = Math.max(0, y - 5) ** 1.35 * 0.1;
    const cx = x - half * lean;
    const b = bearing(cx, z);
    const depth = girth(y, b) - y * 0.05 - Math.hypot(cx, z);
    const gap = cx * half > 0.4 + (ctx.noise(z * 4, y, { scale: 5 }) - 0.5) * 2;
    const tall = edge(b) - (half > 0 ? 11 : 0);
    if (!gap || depth < 0 || depth > shellOf(y) + 0.3 || y > tall) continue;
    const scar = depth > shellOf(y) - 0.9;
    const burnt = ctx.noise(z * 2, y * 2, { scale: 5, salt: 12 }) > 0.56;
    ctx.set(x, y, z, scar && burnt ? "resin_block" : skin(x, y, z, depth));
  }
}

const FACES = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
] as const;

/** Drops every splinter that does not reach the ground. */
function prune({ ctx, solid }: Timber): void {
  const all = [...cellsIn([-24, 0, -24, 24, TOP + 3, 24])];
  const queue = all.filter(([x, y, z]) => y === 0 && solid(x, y, z));
  const held = new Set(queue.map(String));
  for (const [x, y, z] of queue)
    for (const [dx, dy, dz] of FACES) {
      const next = [x + dx, y + dy, z + dz] as const;
      if (next[1] < 0 || held.has(String(next)) || !solid(...next)) continue;
      held.add(String(next));
      queue.push(next);
    }
  for (const cell of all)
    if (solid(...cell) && !held.has(String(cell))) ctx.set(...cell, ctx.KEEP);
}

const CROWNS = { stump, claw, split } as const;

export function crown(t: Timber, kind: Crown): void {
  CROWNS[kind](t);
  buttresses(t);
  // The hall stays clear, whatever the roots did at the foot of the trunk.
  t.fill(
    [-15, 0, -15, 15, 7, 15],
    t.ctx.AIR,
    (x, y, z) => Math.hypot(x, z) < girth(y, bearing(x, z)) - shellOf(y) - 0.2,
  );
  openings(t);
  prune(t);
}
