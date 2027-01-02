import { name } from "./posts.ts";
import type { Dir } from "@shepherdjerred/mc-build/dsl/types.ts";
import {
  FACES,
  INWARD,
  kit,
  onFace,
  square,
  type Kit,
  type Part,
} from "./kit.ts";
import { court } from "./crown-court.ts";
import { windowFaces } from "./crown-faces.ts";
import {
  crownStairs,
  grip,
  hangingTowers,
  towerBridges,
  towerDistance,
} from "./crown-towers.ts";
import { shaftLining, shaftTurn } from "./stair.ts";

/** Outer face of the curtain: splayed into the rock, flared at the foot. */
function curtainRadius(y: number): number {
  if (y >= -5) return 19;
  if (y === -6) return 18;
  if (y >= -13) return 17;
  return y === -14 ? 18 : 19;
}

/** The curtain's corners are cut back, so sky shows before each tower. */
function onCurtain(x: number, y: number, z: number): boolean {
  const d = square(x, z);
  const corner = Math.abs(x) + Math.abs(z);
  if (d > curtainRadius(y) || corner > (y >= -4 || y < -14 ? 35 : 32))
    return false;
  return d > 15 || y === -17 || y >= -1;
}

function curtain(k: Kit): void {
  const { m } = k;
  k.solid([-19, 19, -17, 0, -19, 19], (x, y, z) => onCurtain(x, y, z), {
    material: m.crown,
    stairs: crownStairs,
  });
  k.each([-15, 15, -16, -2, -15, 15], (x, y, z) => {
    k.set(x, y, z, k.air);
  });
  // Rough stone that grips the rock.
  k.each([-19, 19, 1, 10, -19, 19], (x, y, z) => {
    // The column over the stair belongs to the shaft parts, and the two cells
    // beside it stay free for a later lift.
    if ((square(x, z) > 7 || y <= 7) && y <= grip(k, x, z))
      k.set(x, y, z, m.grip);
  });
  k.each([-19, 19, -21, -16, -19, 19], (x, y, z) => {
    if (square(x, z) !== 19 || !onCurtain(x, -17, z)) return;
    if (y === -17) k.set(x, y, z, m.pale);
    else if (y === -16) k.set(x, y, z, m.frame);
    else if (y === -18) k.set(x, y, z, m.tuff);
    else if (towerDistance(x, z) > 5.5 && k.merlon(x, z, 19, false))
      k.set(x, y, z, m.frame);
  });
}

/** How far out a buttress stands at a height. */
function buttressReach(y: number): number {
  return Math.min(23, 18 + Math.floor((y + 13) / 3));
}

/** How high a buttress still stands in the rock at a column; always above 0. */
function buttressStands(k: Kit, x: number, z: number): number {
  return 2 + k.ctx.noise(x, z, { scale: 4, salt: 9 }) * 8;
}

/** One course of a buttress: a slice across it at one height. */
function buttressCourse(k: Kit, face: Dir, u: number, y: number): void {
  const { m } = k;
  const front = buttressReach(y);
  const overhangs = buttressReach(y - 1) < front;
  // Dressed stone in the open, rough stone inside the rock.
  const body = y > 0 ? m.grip : m.frame;
  const corbel = k.stair("polished_tuff_stairs", INWARD[face], "top");
  for (let du = -1; du <= 1; du += 1) {
    for (let d = 17; d <= front; d += 1) {
      const [x, z] = onFace(face, u + du, d);
      if (buttressStands(k, x, z) >= y)
        k.set(x, y, z, d === front && overhangs ? corbel : body);
    }
  }
}

/** Buttresses that lean outward as they climb and vanish into the rock. */
function buttresses(k: Kit): void {
  for (const face of FACES)
    for (const u of [-6, 6])
      for (let y = -13; y <= 8; y += 1) buttressCourse(k, face, u, y);
}

export const crown: Part = (ctx, dy = 0) => {
  const k = kit(ctx, dy);
  curtain(k);
  buttresses(k);
  hangingTowers(k);
  windowFaces(k);
  towerBridges(k);
  shaftLining(k, 0);
  shaftTurn(k, 0);
  court(k);
  name(k, [["start", 0, -16, 8]]);
};
