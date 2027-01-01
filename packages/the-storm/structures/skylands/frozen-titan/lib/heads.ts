import {
  cells,
  Forge,
  type Limb,
  type Part,
  type Point,
  type Spot,
} from "./form.ts";
import { armour, CLEAR, ICE, steel, TRIM } from "./plate.ts";
import { mind } from "./mind.ts";
import { weather } from "./weather.ts";
import { inTorso } from "./torso.ts";

/** The collar and everything under the chin is part of the trunk. */
function belowHead(at: Point): boolean {
  return at[1] < 31 || inTorso(at);
}

const HELM: Limb = {
  from: [0, 31, -1],
  to: [0, 46, -1],
  size: (s) => {
    const dome = Math.sqrt(Math.max(0.08, 1 - (Math.max(0, s - 8) / 8) ** 2));
    return [7.6 * dome, 8.6 * dome];
  },
  power: 3,
};

/** The copper brow over the eyes, and the slots to breathe through. */
function visor({ at }: Spot): string | null {
  const [x, y, z] = at;
  const wide = Math.abs(x);
  if (z < 4 || wide > 6) return null;
  const brow = y === 38 || (y === 37 && wide > 4);
  if (brow) return TRIM;
  // Breathing slots on both cheeks.
  const slot = y >= 32 && y <= 33 && wide > 1 && wide % 2 === 0;
  return slot ? "black_concrete" : null;
}

/** Two panes of clear ice under a row of light, open to the room behind. */
function eyes(f: Forge): void {
  cells([-5, 5], [34, 36], [5, 9], ([x, y, z]) => {
    if (x === 0 || f.bare([x, y, z])) return;
    const pane = f.bare([x, y, z + 1]) ? CLEAR : f.ctx.AIR;
    f.set([x, y, z], y === 36 ? "sea_lantern" : pane);
  });
}

function helm(f: Forge): void {
  f.cast(HELM, (spot) => {
    const face = spot.edge > 0.7 ? visor(spot) : null;
    return face ?? armour(f, { cold: 0.12, trim: false })(spot);
  });
  mind(f);
  eyes(f);
  // The nose guard, standing out from the face.
  f.box([0, 0], [33, 44], [7, 8], TRIM);
}

/** A horned helm. */
export const horned: Part = (ctx, lift) => {
  const f = new Forge(ctx, lift, belowHead);
  helm(f);
  for (const side of [-1, 1]) {
    const pieces: Limb[] = [
      {
        from: [side * 6, 41, -1],
        to: [side * 12, 42, 0],
        size: () => [2.6, 2.6],
      },
      {
        from: [side * 12, 41, 0],
        to: [side * 14, 49, 1],
        size: (s) => [2.3 - s * 0.1, 2.3 - s * 0.1],
      },
      {
        from: [side * 14, 48, 1],
        to: [side * 12, 54, 3],
        size: (s) => [1.5 - s * 0.13, 1.5 - s * 0.13],
      },
    ];
    for (const piece of pieces)
      f.cast(piece, ({ at }) => (f.bare(at) ? "bone_block" : null));
  }
  weather(f, { xs: [-16, 16], zs: [-15, 10], low: 60, high: 55 });
};

/** A fin of ice in a copper edge, from the brow down to the neck. */
function crest(f: Forge): void {
  cells([-1, 1], [36, 53], [-13, 7], (at) => {
    const [x, y, z] = at;
    const top = Math.round(53 - ((z + 2) / 5) ** 2 * 1.6);
    const under = z >= -8 && y < 43;
    if (under || y > top || !f.bare(at)) return;
    const rim = y >= top - 1 || z === -13 || z === 7;
    if (!rim) f.set(at, ICE);
    else if (x === 0) f.set(at, TRIM);
  });
}

/** A crested helm with a mane of ice down the back. */
export const crested: Part = (ctx, lift) => {
  const f = new Forge(ctx, lift, belowHead);
  helm(f);
  crest(f);
  for (const side of [-1, 1])
    f.cast(
      {
        from: [side * 8, 32, 2],
        to: [side * 9, 42, -2],
        size: () => [1.2, 3.4],
        power: 4,
      },
      ({ at }) => (f.bare(at) ? steel(f, at) : null),
    );
  weather(f, { xs: [-16, 16], zs: [-15, 10], low: 60, high: 55 });
};
