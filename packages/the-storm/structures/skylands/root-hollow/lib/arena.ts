/**
 * The great cavern: the path winds once round it, a lamp of sap hangs in its
 * middle, and root burrows open on its floor and on the path above.
 */
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import type { Cell } from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import {
  ARENA,
  DROP,
  HIGH_BURROWS,
  LEDGE,
  LOW_BURROWS,
  PIT,
  WALL,
  onStair,
  pathAt,
  stairAt,
  type Hollow,
} from "./dig.ts";
import { LIVE, bearing, polar, type Timber } from "./timber.ts";

/** Roots spread from the well over the roof, and run down the outer wall. */
function roof({ live }: Timber): void {
  for (let k = 0; k < 10; k += 1) {
    const b = k * 36 + 10;
    const [x0, z0] = polar(b, 4.4);
    const [x1, z1] = polar(b + 24, 20);
    live({ from: [x0, -12, z0], to: [x1, -14, z1], thick: [1.5, 1.3] });
    const [x2, z2] = polar(b + 30, 20.3);
    live({ from: [x1, -14, z1], to: [x2, ARENA, z2], thick: [1.3, 1.1] });
  }
}

/** Roots down the cliff under the path, clear of every opening. */
function cliff({ live }: Timber): void {
  const gates = [0, ...LOW_BURROWS.map(([b]) => b)];
  for (let b = 14; b < 350; b += 15) {
    const near = gates.some((g) => Math.abs(((b - g + 540) % 360) - 180) < 17);
    const top = b > DROP[1] ? LEDGE - 5 : Math.floor(pathAt(b)) - 1;
    if (near || top < ARENA + 1) continue;
    const [x0, z0] = polar(b, 14.4);
    const [x1, z1] = polar(b + 5, 14.1);
    live({ from: [x0, top, z0], to: [x1, ARENA - 1, z1], thick: [0.9, 1.2] });
  }
}

/** Opens the route again where a root has grown into it. */
function clearWay({ ctx }: Timber, hollow: Hollow): void {
  for (const [x, y, z] of cellsIn([-20, ARENA, -20, 20, LEDGE + 3, 20])) {
    const r = Math.hypot(x, z);
    const space = hollow.at(x, y, z);
    const pit = r < PIT - 0.9;
    const walk = r < WALL - 0.9 && r > PIT && y < pathAt(bearing(x, z)) + 3;
    if (space === "way" || space === "burrow" || (space && (pit || walk)))
      ctx.set(x, y, z, ctx.AIR);
  }
}

/** Half steps down the path, and a root along its edge as a rail. */
function path({ ctx, mat }: Timber): void {
  for (const [x, , z] of cellsIn([-20, 0, -20, 20, 0, 20])) {
    const r = Math.hypot(x, z);
    const b = bearing(x, z);
    if (r < PIT || r >= WALL || b > DROP[1] || onStair(x, z)) continue;
    const feet = pathAt(b);
    const low = Math.floor(feet);
    const rail = r < PIT + 1.05 && feet > ARENA + 1;
    if (rail) for (let y = low; y < feet + 1; y += 1) ctx.set(x, y, z, LIVE);
    else if (low < feet) ctx.set(x, low, z, "mud_brick_slab[type=bottom]");
  }
  for (let x = 9; x >= 2; x -= 1) {
    for (let z = -16; z <= -14; z += 1)
      ctx.set(
        x,
        stairAt(x),
        z,
        mat.stairs("mud_brick_stairs", { ascend: "right" }),
      );
    ctx.set(x, stairAt(x), -13, LIVE);
    ctx.set(x, stairAt(x) + 1, -13, LIVE);
  }
  for (let x = 0; x <= 1; x += 1) ctx.set(x, LEDGE, -13, LIVE);
}

/** Six curling arms from the middle to the ring. */
const arm = (x: number, z: number): boolean => {
  const turn = (bearing(x, z) + Math.hypot(x, z) * 9) % 60;
  return turn < 9 && Math.hypot(x, z) > 4;
};

/** A flat, open floor: rings of root set flush in trodden earth. */
function floor({ fill }: Timber): void {
  fill(
    [-14, ARENA - 1, -14, 14, ARENA - 1, 14],
    (x, _y, z) => {
      const r = Math.hypot(x, z);
      if (r < 1.5) return "ochre_froglight";
      if (r < 3) return LIVE;
      if (Math.abs(r - 11.5) < 0.6) return LIVE;
      return arm(x, z) && r < 11 ? LIVE : "packed_mud";
    },
    (x, _y, z) => Math.hypot(x, z) < 12.6,
  );
}

/** A drop of glowing sap in a cage of roots, under the hall's grate. */
function lamp({ ctx, live, ball, fill }: Timber): void {
  for (let k = 0; k < 4; k += 1) {
    const [x0, z0] = polar(k * 90 + 20, 4.2);
    const [x1, z1] = polar(k * 90 + 110, 1.6);
    live({ from: [x0, -12, z0], to: [x1, -17, z1], thick: [0.9, 0.7] });
  }
  ball([0, -18, 0], 2.3, "resin_block");
  ball([0, -18, 0], 1.5, "ochre_froglight");
  fill([-2, -20, -2, 2, -16, 2], "shroomlight", (x, y, z) => {
    const [a, b] = [Math.abs(x), Math.abs(z)];
    return a + b === 2 && a !== b && y === -18;
  });
  fill([0, -22, 0, 0, -20, 0], "shroomlight", (_x, y) => y > -22);
  ctx.set(0, -22, 0, "ochre_froglight");
}

type Burrow = {
  bearing: number;
  feet: number;
  height: number;
  mouth: number;
  end: number;
};

/** An arch of dead, pale root round a burrow, and a curtain of roots at its end. */
function burrow(t: Timber, at: Burrow): void {
  const { ctx, root, ball, free } = t;
  const [dx, dz] = polar(at.bearing, 1);
  const spot = (out: number, across: number, y: number): Cell => [
    dx * out + dz * across,
    y,
    dz * out - dx * across,
  ];
  const { feet, height, mouth, end } = at;
  for (const s of [-1, 1]) {
    root({
      from: spot(mouth, s * 3, feet - 1),
      to: spot(mouth, s * 2.2, feet + height),
      thick: [1.1, 0.8],
    });
  }
  root({
    from: spot(mouth, -2.4, feet + height),
    to: spot(mouth, 2.4, feet + height),
    thick: [0.7, 0.7],
  });
  ball(spot(mouth + 0.4, 0, feet + height), 0.6, "shroomlight");
  for (const s of [-1, 0, 1]) {
    const [x, y, z] = spot(end, s, feet + height - 1);
    const cell = [Math.round(x), y, Math.round(z)] as const;
    for (let k = 0; k < height; k += 1)
      if (free(cell[0], y - k, cell[2]) && !free(cell[0], y - k + 1, cell[2]))
        ctx.set(cell[0], y - k, cell[2], k < 2 ? "mangrove_roots" : ctx.AIR);
  }
}

/** Glow berries from the roof, thickest between the lamp and the wall. */
function lights({ ctx, berries, free, solid }: Timber): void {
  for (let k = 0; k < 60; k += 1) {
    const r = 5.5 + ctx.rng() * 12;
    const [a, b] = polar(ctx.rng() * 360, r);
    const [x, z] = [Math.round(a), Math.round(b)];
    const length = r > PIT - 1 ? 1 : 2 + Math.floor(ctx.rng() * 5);
    const top = [-13, -14, -15].find(
      (y) => free(x, y, z) && solid(x, y + 1, z),
    );
    if (top !== undefined && r < WALL - 1.5) berries([x, top, z], length);
  }
  // The shelf nobody can walk to is left to the moss.
  for (const [x, , z] of cellsIn([-20, 0, -20, 20, 0, 20])) {
    const r = Math.hypot(x, z);
    if (bearing(x, z) <= DROP[1] + 3 || r < PIT || r > WALL || onStair(x, z))
      continue;
    const y = LEDGE - 5;
    if (!free(x, y + 1, z) || !solid(x, y, z)) continue;
    ctx.set(x, y, z, "moss_block");
    const draw = ctx.rng();
    if (draw < 0.12) ctx.set(x, y + 1, z, "azalea");
    else if (draw < 0.5) ctx.set(x, y + 1, z, "fern");
    else if (draw < 0.6) ctx.set(x, y, z, "verdant_froglight");
  }
}

export function arena(t: Timber, hollow: Hollow): void {
  roof(t);
  cliff(t);
  for (const [b, feet, height] of LOW_BURROWS)
    burrow(t, { bearing: b, feet, height, mouth: 14, end: 20 });
  for (const b of HIGH_BURROWS)
    burrow(t, {
      bearing: b,
      feet: Math.floor(pathAt(b)),
      height: 4,
      mouth: 19.8,
      end: 21.4,
    });
  clearWay(t, hollow);
  floor(t);
  path(t);
  lamp(t);
  lights(t);
}
