import { Forge, type Limb, type Part, type Point } from "./form.ts";
import { boots, kneeWay, standWay } from "./marrow.ts";
import { inHatch, inKnee } from "./poses.ts";
import { inTorso } from "./torso.ts";
import { weather } from "./weather.ts";
import { armour, DEEP_ICE, ICE, lames, steel, TRIM } from "./plate.ts";

/** Height of the hips above the ground in each pose. */
export const STANDING = 30;
export const KNEELING = 17;

/** A boot: sole, toe cap and ankle, pointing to the front. */
function boot(f: Forge, [x, , z]: Point): void {
  const shape: Limb = {
    from: [x, 2, z - 8],
    to: [x, 2, z + 12],
    size: (s) => [
      s > 15 ? 6.4 - (s - 15) * 0.25 : 6.2,
      s < 11 ? 8 : 8 - (s - 11) * 0.28,
    ],
    power: 4,
  };
  f.cast(shape, (spot) => {
    if (spot.at[1] < -4) return null;
    if (spot.at[1] < 1) return "polished_blackstone";
    return armour(f, { cold: 0.35, pitch: 5 })(spot);
  });
}

/** A knee: a round cop with a wing, wider than the leg. */
function knee(f: Forge, [x, y, z]: Point, front: number): void {
  f.cast(
    {
      from: [x, y - 5, z + front],
      to: [x, y + 5, z + front],
      size: (s) => {
        const r = 7.6 * Math.sqrt(Math.max(0.2, 1 - ((s - 5) / 7) ** 2));
        return [r, r];
      },
    },
    ({ at, along, edge }) => {
      if (edge < 0.7) return ICE;
      return Math.abs(along - 5) < 1 ? TRIM : steel(f, at);
    },
  );
}

/** The belt, the plates that hang from it, and the cloth between the legs. */
function hips(f: Forge, hip: number): void {
  f.cast(
    {
      from: [0, hip - 7, 0],
      to: [0, hip - 1, 0],
      size: () => [12, 9.4],
      power: 3.4,
    },
    armour(f, { cold: 0.3, pitch: 7, trim: false }),
  );
  for (const side of [-1, 1])
    f.cast(
      {
        from: [side * 11, hip - 1, 1],
        to: [side * 14, hip - 11, 3],
        size: (s) => [3.4, 8 - Math.max(0, s - 5) * 0.5],
        power: 5,
      },
      armour(f, { cold: 0.3, pitch: 4 }),
    );
  for (let y = hip - 15; y <= hip - 2; y += 1)
    for (let x = -3; x <= 3; x += 1) {
      const torn = y < hip - 11 && (x * 5 + y * 3) % 4 === 0;
      if (!torn)
        f.set([x, y, 9], x === -3 || x === 3 ? TRIM : "cyan_terracotta");
    }
}

/** Ice that has grown up round the legs out of the ground. */
function glacier(
  f: Forge,
  spikes: readonly (readonly [Point, number, Point])[],
): void {
  for (const [root, radius, tip] of spikes)
    f.cast(
      {
        from: root,
        to: tip,
        size: (s, length) => {
          const r = radius * (1 - s / (length + 1)) + 0.5;
          return [r, r];
        },
        power: 2,
      },
      (spot) => {
        if (!f.bare(spot.at)) return null;
        return f.grain(spot.at, 4, 7) > 0.55 ? DEEP_ICE : ICE;
      },
    );
}

/** One upright leg from ankle to hip. */
function leg(f: Forge, ankle: Point, top: Point): void {
  f.cast(
    { from: top, to: ankle, size: lames([5.6, 5.8], 0.9, 6), power: 3 },
    armour(f, { cold: 0.38, pitch: 6 }),
  );
}

/** Cells that the legs leave alone: deep ground, and all above the
 * hips but the raised knee. */
function beyond(hip: number): (at: Point) => boolean {
  return ([x, y, z]) => {
    const up: Point = [x, y - hip, z];
    if (inHatch(up)) return false;
    const near = up[1] >= 0 && !inKnee(up);
    return y < -4 || near || inTorso(up);
  };
}

/** Standing, the left foot a step ahead. */
export const standing: Part = (ctx) => {
  const f = new Forge(ctx, 0, beyond(STANDING));
  leg(f, [-11, 6, 6], [-7, 29, 1]);
  leg(f, [11, 6, -6], [7, 29, -1]);
  boot(f, [-11, 0, 8]);
  boot(f, [11, 0, -6]);
  knee(f, [-9.5, 18, 4], 1);
  knee(f, [9.5, 18, -3], 1);
  hips(f, STANDING);
  boots(f, 8, 3);
  standWay(f);
  glacier(f, [
    [[15, -4, -10], 8, [13, 24, -6]],
    [[4, -4, -14], 8, [6, 15, -12]],
    [[18, -4, 2], 6, [20, 14, 4]],
    [[-4, -4, -6], 6, [-5, 10, -3]],
    [[2, -4, 4], 5, [1, 9, 3]],
    [[-19, -4, -4], 5, [-20, 9, -6]],
  ]);
  weather(f, { xs: [-26, 26], zs: [-26, 26], low: 4, high: STANDING - 2 });
};

/** On one knee, the left foot planted in front. */
export const kneeling: Part = (ctx) => {
  const f = new Forge(ctx, 0, beyond(KNEELING));
  leg(f, [-11, 5, 12], [-10, 17, 13]);
  f.cast(
    {
      from: [-7, 15, -2],
      to: [-10, 16, 14],
      size: lames([6, 6.4], 0.8, 6),
      power: 3,
    },
    armour(f, { cold: 0.3 }),
  );
  boot(f, [-11, 0, 13]);
  knee(f, [-10, 17, 14], 1);
  leg(f, [10, 4, 3], [7, 16, -1]);
  f.cast(
    {
      from: [10, 3, 5],
      to: [10, 2, -18],
      size: lames([6, 6], 0.8, 6),
      power: 3,
    },
    (spot) => (spot.at[1] < -4 ? null : armour(f, { cold: 0.5 })(spot)),
  );
  knee(f, [10, 4, 5], 1);
  hips(f, KNEELING);
  boots(f, 13, 11);
  // Two pockets between the thighs and the plates, closed on all sides.
  f.set([-14, 6, -3], "sea_lantern");
  f.set([16, 7, -3], "sea_lantern");
  kneeWay(f);
  glacier(f, [
    [[16, -4, -8], 8, [18, 15, -6]],
    [[3, -4, -14], 8, [4, 12, -10]],
    [[19, -4, 6], 5, [20, 9, 8]],
    [[0, -4, 4], 6, [-1, 9, 4]],
    [[-15, -4, -6], 7, [-17, 13, -7]],
    [[8, -4, -20], 5, [9, 9, -21]],
  ]);
  weather(f, { xs: [-26, 26], zs: [-26, 26], low: 4, high: KNEELING - 2 });
};
