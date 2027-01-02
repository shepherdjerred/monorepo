import { Forge, type Part, type Point } from "./form.ts";
import { axeHead, greatBlade, longShield } from "./gear.ts";
import { armPieces, inKnee, POSES, type Pose } from "./poses.ts";
import { armour, steel, TRIM } from "./plate.ts";
import { weather } from "./weather.ts";
import { inTorso } from "./torso.ts";

/** Cells of the trunk, and of the knee that is up when it kneels. */
function taken(at: Point): boolean {
  return inTorso(at) || inKnee(at);
}

/** Casts a whole arm in plates. */
function arm(f: Forge, pose: Pose): void {
  for (const piece of armPieces(pose))
    f.cast(piece, armour(f, { cold: 0.3, pitch: 5 }));
}

/** A fist round an upright shaft. */
function fist(f: Forge, [x, y, z]: Point): void {
  f.cast(
    {
      from: [x, y - 3, z],
      to: [x, y + 3, z],
      size: () => [3.4, 3.4],
      power: 4,
    },
    ({ at }) => {
      return (at[1] - y) % 2 === 0
        ? "polished_deepslate"
        : "polished_blackstone";
    },
  );
}

/** Right arm raised, hand open: stop. */
export const raised: Part = (ctx, lift) => {
  const f = new Forge(ctx, lift, taken);
  arm(f, POSES.raised);
  f.cast(
    { from: [19, 43, 8], to: [19, 48, 8], size: () => [3.9, 1.9], power: 4 },
    ({ at }) => steel(f, at),
  );
  for (const [x, tall] of [
    [16, 51],
    [18, 54],
    [20, 53],
    [22, 51],
  ] as const) {
    f.box([x, x], [48, tall], [8, 9], "polished_deepslate");
    f.set([x, 49, 9], TRIM);
  }
  f.box([14, 15], [44, 47], [8, 9], "polished_deepslate");
  weather(f, { xs: [8, 27], zs: [-12, 18], low: -2, high: 56 });
};

/** Right arm across the body behind a long shield. */
export const shield: Part = (ctx, lift) => {
  const f = new Forge(ctx, lift, taken);
  arm(f, POSES.shield);
  longShield(f, 17);
  weather(f, { xs: [8, 27], zs: [-12, 15], low: -2, high: 56 });
};

/** Left arm holding a halberd upright. */
export const halberd: Part = (ctx, lift) => {
  const f = new Forge(ctx, lift, taken);
  const [x, z] = [-21, 13];
  arm(f, POSES.halberd);
  f.box([x, x], [-12, 53], [z, z], "stripped_dark_oak_wood");
  fist(f, [x, 9, z]);
  axeHead(f, x, z);
  for (const y of [33, 47, -8])
    f.box([x - 1, x + 1], [y, y], [z - 1, z + 1], TRIM);
  weather(f, { xs: [-26, -8], zs: [-12, 13], low: -2, high: 56 });
};

/** Left arm holding a greatsword upright before the shoulder. */
export const sword: Part = (ctx, lift) => {
  const f = new Forge(ctx, lift, taken);
  const [x, z] = [-19, 14];
  arm(f, POSES.sword);
  f.box([x, x], [3, 15], [z, z], "polished_blackstone");
  f.box([x - 1, x + 1], [0, 2], [z - 1, z + 1], TRIM);
  fist(f, [x, 9, z]);
  f.box([x - 6, x + 6], [15, 16], [z, z], TRIM);
  f.box([x - 1, x + 1], [14, 17], [z - 1, z + 1], "waxed_copper_block");
  greatBlade(f, x, z);
  weather(f, { xs: [-27, -8], zs: [-12, 14], low: -2, high: 56 });
};
