import {
  cells,
  Forge,
  holds,
  type Limb,
  type Part,
  type Point,
  type Reach,
} from "./form.ts";
import { rooms } from "./organs.ts";
import { inArms, inHatch, inKnee } from "./poses.ts";
import { weather } from "./weather.ts";
import { armour, CLEAR, DEEP_ICE, ICE, lames, steel, TRIM } from "./plate.ts";

/** The trunk, from the hips (y 0) to the collar. */
const WAIST: Limb = {
  from: [0, 0, -1.5],
  to: [0, 10, -1.5],
  size: lames([10.8, 10.4], 0.8, 4),
  power: 3.2,
};
const CHEST: Limb = {
  from: [0, 9, -1],
  to: [0, 29, -1],
  size: (s) => [
    s < 8 ? 11.5 + s * 0.45 : 15.1 - Math.max(0, s - 15) * 1.3,
    s < 8 ? 11 + s * 0.15 : 12.2 - Math.max(0, s - 14) * 0.5,
  ],
  power: 3.4,
};
const COLLAR: Limb = {
  from: [0, 25, -1],
  to: [0, 33, -1],
  size: (s) => [8.6 + s * 0.16, 9 + s * 0.12],
  power: 2.6,
};
function shoulder(side: number): Limb {
  return {
    from: [side * 18.5, 17, -1],
    to: [side * 18.5, 31, -1],
    size: (s) => {
      const r = Math.sqrt(Math.max(0.05, 1 - ((s - 5) / 9.5) ** 2));
      return [7.3 * r, 9.4 * r];
    },
    power: 2.8,
  };
}
/** The muscle from shoulder to neck; the stair to the head runs in it. */
function slope(side: number): Limb {
  return {
    from: [side * 17, 25, 0],
    to: [side * 5, 31, 0],
    size: () => [4.4, 5],
    power: 3,
  };
}
/** A plate that stands out from the back: the stair in the spine is in it. */
const BACK: Limb = {
  from: [-0.5, 0, -11],
  to: [-0.5, 27, -11],
  size: (s) => {
    const shrink = Math.max(0, s - 24) * 0.8;
    return [8.6 - shrink, 3.7 - shrink];
  },
  power: 6,
};
const BODY = [
  BACK,
  WAIST,
  CHEST,
  COLLAR,
  slope(-1),
  slope(1),
  shoulder(-1),
  shoulder(1),
];

/** Cells the head owns below its chin: the room that opens into the neck. */
export const MIND: { xs: Reach; zs: Reach; floor: number } = {
  xs: [-5, 5],
  zs: [-7, 5],
  floor: 31,
};
function inMind([x, y, z]: Point): boolean {
  const { xs, zs, floor } = MIND;
  const wide = x >= xs[0] && x <= xs[1];
  return wide && y >= floor && z >= zs[0] && z <= zs[1];
}

const solid = holds(BODY);
/** True where the trunk is, so that arms and heads stop at it. */
export function inTorso(at: Point): boolean {
  return at[1] >= 0 && !inMind(at) && solid(at);
}

/** Plates down the spine, standing out from the back like a ridge. */
function spine(f: Forge): void {
  for (let y = 1; y <= 27; y += 5)
    f.cast(
      {
        from: [0, y, -12],
        to: [0, y + 3, -14],
        size: () => [3.4, 2.6],
        power: 3,
      },
      (spot) => (spot.edge > 0.75 ? TRIM : steel(f, spot.at)),
    );
}

/** The crack in the breastplate: the heart shines through clear ice. */
function crack(f: Forge): void {
  cells([-7, 7], [13, 23], [8, 13], (at) => {
    const [x, y, z] = at;
    const middle = Math.round(Math.sin(y * 1.1) * 1.5);
    const off = Math.abs(x - middle);
    const half = crackHalf(y);
    if (off > half + 1 || f.bare(at)) return;
    const skin = f.bare([x, y, z + 1]) || f.bare([x, y, z + 2]);
    const clear = skin ? CLEAR : f.ctx.AIR;
    f.set(at, off > half ? DEEP_ICE : clear);
  });
}

function crackHalf(y: number): number {
  if (y === 18) return 4;
  return y < 15 || y > 21 ? 1 : 3;
}

/** The belt buckle is the round copper window of every Skylands building. */
function buckle(f: Forge): void {
  cells([-3, 3], [1, 7], [9, 9], ([x, y, z]) => {
    const r = Math.hypot(x, y - 4);
    if (r > 3.3) return;
    f.set([x, y, z], r > 2.2 ? "waxed_copper_block" : CLEAR);
    if (r > 2.2) f.set([x, y, z + 1], "waxed_copper_block");
  });
  // Close the notch between the belt and a raised thigh.
  for (const x of [-4, 4]) f.set([x, 3, 9], TRIM);
}

function plates(f: Forge): void {
  f.cast(BACK, armour(f, { cold: 0.25, pitch: 5 }));
  f.cast(WAIST, armour(f, { cold: 0.2, pitch: 4 }));
  f.cast(CHEST, ({ at, edge }) => {
    if (edge < 0.8) return ICE;
    // A raised middle line, and a hem of copper along the bottom edge.
    if (at[1] === 10 || at[1] === 24) return TRIM;
    return armour(f, { cold: 0.22, trim: false })({
      at,
      edge: 1,
      along: 1,
      length: 1,
      across: 0,
      deep: 0,
    });
  });
  for (const side of [-1, 1]) {
    f.cast(slope(side), armour(f, { cold: 0.2, trim: false }));
    f.cast(shoulder(side), armour(f, { cold: 0.25, pitch: 5 }));
  }
  f.cast(COLLAR, (spot) => armour(f, { cold: 0.1, pitch: 8 })(spot));
}

/** Cells past the trunk that an arm or a head may need. */
function outside(at: Point): boolean {
  const [x, y, z] = at;
  const wide = Math.abs(x);
  const head = y > 32 && wide < 10 && Math.abs(z) < 12;
  const armpit = wide > 14 && y < 18;
  return (
    !solid(at) && (head || armpit || inKnee(at) || wide > 23 || inArms(at))
  );
}

export const torso: Part = (ctx, lift) => {
  const f = new Forge(
    ctx,
    lift,
    (at) => at[1] < 0 || inHatch(at) || inMind(at) || outside(at),
  );
  spine(f);
  plates(f);
  rooms(f);
  crack(f);
  buckle(f);
  weather(f, { xs: [-27, 27], zs: [-17, 15], low: 4, high: 34 });
};
