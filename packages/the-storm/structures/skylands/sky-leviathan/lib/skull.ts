/**
 * The Leviathan's skull, resting on its jaw. The spine enters at the nape, six
 * blocks up, and the only room is the brain case behind the eyes.
 */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  hideLights,
  lantern,
  porthole,
  stand,
  variant,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { skeleton, type Skeleton } from "./bone.ts";

/** Feet in the brain case. */
const FLOOR = 6;
const NAPE = -11;
const EYE = { y: 10, z: 1 } as const;
const SNOUT = 17;

/** Half the width of the upper skull in front of the eyes. */
const muzzle = (z: number): number =>
  6.6 - Math.max(0, z - 2) * 0.24 + (z > 12 ? 0.5 : 0);
const bridge = (z: number): number => 13 - Math.max(0, z - 2) * 0.36;

function inCranium(x: number, y: number, z: number, skin = 0): boolean {
  const [a, b, c] = [
    x / (8.4 - skin),
    (y - 9) / (6.7 - skin),
    (z + 3) / (8.9 - skin),
  ];
  return a * a + b * b + c * c <= 1;
}
function inMuzzle(x: number, y: number, z: number): boolean {
  if (z < 0 || z > SNOUT) return false;
  const top = bridge(z) - Math.max(0, z - 14) * 0.8;
  const [w, h] = [muzzle(z) - Math.max(0, z - 14) * 0.7, top - 4];
  const [a, b] = [Math.abs(x) / w, (y - 4) / h];
  return y >= 4 && a ** 2.6 + Math.max(0, b) ** 2.6 <= 1;
}

function shell(s: Skeleton): void {
  const { ctx, fill, bones, limb } = s;
  fill([-9, 3, -12, 9, 16, 6], bones.z, (x, y, z) => inCranium(x, y, z));
  fill([-8, 4, 0, 8, 14, SNOUT], bones.z, inMuzzle);
  // Cheekbones and brows stand off the skull, so it has shadows by day.
  for (const h of [-1, 1]) {
    limb({
      from: [6.4 * h, 7, 6],
      to: [7.6 * h, 5.5, -8],
      thick: [1.3, 1.5],
      bend: [1.6 * h, -0.6, 0],
    });
    limb({
      from: [5 * h, 13.5, 6],
      to: [7.4 * h, 13.4, -4],
      thick: [1, 1.5],
      bend: [1.2 * h, 0.8, 0],
    });
  }
  limb({
    from: [0, 15, -9],
    to: [0, 9.6, 12],
    thick: [1.3, 0.7],
    bend: [0, 2, 0],
  });
  // Nostrils, and the slots over the palate.
  for (const h of [-1, 1]) {
    fill(
      [-9, 6, 12, 9, 10, 15],
      ctx.AIR,
      (x, y, z) => Math.hypot(x - 2.4 * h, y - 8.6, z - 13.6) < 1.5,
    );
    fill(
      [-9, 6, 6, 9, 9, 10],
      ctx.AIR,
      (x, y, z) => x * h > 4 && Math.hypot(y - 7.4, (z - 8) * 0.7) < 1.5,
    );
  }
}

/** The hollow behind the eyes, its floor level with the top of the spine. */
function brainCase(s: Skeleton): void {
  const { ctx, fill, bones } = s;
  const room = (x: number, y: number, z: number): boolean =>
    y >= FLOOR && z < 4 && inCranium(x, y, z, 1.9);
  fill([-8, FLOOR, -11, 8, 15, 4], ctx.AIR, room);
  fill([-7, FLOOR - 1, -10, 7, FLOOR - 1, 4], "smooth_quartz", (x, _y, z) =>
    room(x, FLOOR, z),
  );
  // A collar of bone round the one way in.
  fill(
    [-4, 3, NAPE - 1, 4, 11, NAPE + 1],
    bones.y,
    (x, y) => Math.hypot(x, y - 7) < 3.7,
  );
  s.carve([-1, FLOOR, NAPE - 1, 1, FLOOR + 2, -8]);
  ctx.set(0, FLOOR + 2, NAPE - 1, ctx.mat.block("light", { level: "8" }));
}

function eyes(s: Skeleton): void {
  const { ctx, fill } = s;
  for (const h of [-1, 1]) {
    fill(
      [-10, 6, -4, 10, 14, 6],
      ctx.AIR,
      (x, y, z) => x * h > 6 && Math.hypot(y - EYE.y, z - EYE.z) < 3.3,
    );
    // Behind the socket a dark wall, so nothing flies in.
    fill(
      [-6, 5, -4, 6, 15, 6],
      "black_terracotta",
      (x, y, z) => x * h === 6 && Math.hypot(y - EYE.y, z - EYE.z) < 4,
    );
  }
  // Somebody glazed one eye from the inside, and boarded up the other.
  s.carve([4, EYE.y - 1, EYE.z - 1, 5, EYE.y + 1, EYE.z + 1]);
  s.carve([-5, EYE.y - 1, EYE.z - 1, -4, EYE.y + 1, EYE.z + 1]);
  porthole(ctx, [6, EYE.y, EYE.z], "x", "glass");
  for (const [dy, dz] of [
    [-1, -1],
    [0, 0],
    [0, 1],
    [1, -1],
    [-1, 1],
    [1, 0],
  ] as const)
    ctx.set(-5, EYE.y + dy, EYE.z + dz, "stripped_spruce_wood");
}

/** One pair of teeth: the upper hangs from the lip, the lower fits behind it. */
function tooth(s: Skeleton, jaw: number, h: number, z: number): void {
  const lip = Math.round(muzzle(z) - Math.max(0, z - 14) * 0.7 - 1);
  const long = Math.min(z % 4 === 1 ? 3 : 2, 3 - jaw);
  const ivory = (x: number, y: number, at: number, tall: number): void => {
    s.fill([x, y, at, x, y + tall - 1, at], "smooth_quartz", () => true);
  };
  ivory(lip * h, 4 - long, z, long);
  if (z < 14) ivory((lip - 1) * h, jaw, z + 1, 2);
}
function teeth(s: Skeleton, jaw: number): void {
  for (let z = 1; z <= 15; z += 2)
    for (const h of [-1, 1]) if (s.ctx.rng() > 0.14) tooth(s, jaw, h, z);
}

/** Two long bones meeting at the chin, sunk in the ground they fell on. */
function lowerJaw(s: Skeleton, jaw: number): void {
  const { limb, fill, bones } = s;
  for (const h of [-1, 1]) {
    limb({
      from: [6.6 * h, 6.5, -6],
      to: [6.2 * h, jaw - 2, -3],
      thick: [1.7, 2],
    });
    limb({
      from: [6.2 * h, jaw - 2, -3],
      to: [1.6 * h, jaw - 2, 15],
      thick: [2, 1.8],
      bend: [1.1 * h, 0, 0],
    });
  }
  fill(
    [-3, -4, 12, 3, jaw - 1, 16],
    bones.x,
    (x, y, z) => Math.hypot(x, (z - 13) * 1.1) < 3.4 && y < jaw,
  );
  fill(
    [-6, -4, -4, 6, -1, 13],
    bones.z,
    (x, _y, z) => Math.abs(x) < 6 - z * 0.25,
  );
}

/** Three ways the horns have lasted. */
type Horns = (s: Skeleton) => void;
const swept: Horns = ({ limb }) => {
  for (const h of [-1, 1])
    limb({
      from: [5 * h, 13, -4],
      to: [10.5 * h, 21, -13],
      thick: [1.9, 0.5],
      bend: [3 * h, -0.5, 0],
    });
};
const crowned: Horns = ({ limb }) => {
  for (const h of [-1, 1])
    for (const k of [0, 1, 2])
      limb({
        from: [(6 - k * 2) * h, 12 + k, -6],
        to: [(11 - k * 4) * h, 16 + k * 3, -12 + k],
        thick: [1.5, 0.5],
        bend: [h, 0, -1],
      });
};
const snapped: Horns = ({ limb }) => {
  limb({
    from: [5, 13, -4],
    to: [9, 23, -5],
    thick: [2, 0.5],
    bend: [3, -1, -3],
  });
  limb({ from: [-5, 13, -4], to: [-8.4, 17, -6.5], thick: [2, 1.4] });
};

/** Hay piled under the nape, for anyone who has to jump down from it. */
function hayrick(s: Skeleton): void {
  const { ctx, fill } = s;
  for (const h of [-1, 1]) {
    fill(
      [-7, 0, -14, 7, 1, -9],
      "hay_block[axis=x]",
      (x, y, z) => x * h >= 4 && x * h <= 6 - y && (y === 0 || z < -11),
    );
    // Trodden mud under it runs back to the jaw.
    fill([-6, -1, -14, 6, -1, -5], "packed_mud", (x) => x * h >= 4);
    ctx.set(7 * h, 0, -13, "hay_block[axis=z]");
  }
}

/** The reward, in the light of a lamp somebody set into the brow. */
function hoard(s: Skeleton): void {
  const { ctx, mat, fill } = s;
  fill([-1, FLOOR, 2, 1, FLOOR, 3], "waxed_cut_copper", () => true);
  ctx.set(0, FLOOR + 1, 2, mat.block("vault", { facing: "north" }));
  fill(
    [-1, 12, 3, 1, 15, 5],
    "ochre_froglight",
    (x, y, z) => Math.hypot(x, y - 13, z - 4) < 1.1,
  );
  for (const [x, y] of [
    [0, 13],
    [-1, 13],
    [1, 13],
    [0, 12],
  ] as const)
    fill([x, y, 2, x, y, 7], ctx.AIR, (_a, _b, z) => z === 2 || z > 5);
  // The bone cutters' corner: bed, stores and a lamp on a hook.
  ctx.set(
    -4,
    FLOOR,
    -5,
    mat.block("white_bed", { facing: "north", part: "head" }),
  );
  ctx.set(
    -4,
    FLOOR,
    -4,
    mat.block("white_bed", { facing: "north", part: "foot" }),
  );
  ctx.set(4, FLOOR, -5, "barrel");
  ctx.set(4, FLOOR, -4, "stonecutter");
  lantern(ctx, [4, FLOOR + 1, -5], false);
}

export function skull(ctx: BuildContext): void {
  const horns = variant(ctx, [swept, crowned, snapped]);
  const jaw = ctx.rng() < 0.5 ? 0 : 1;
  const s = skeleton(ctx);
  lowerJaw(s, jaw);
  shell(s);
  horns(s);
  brainCase(s);
  eyes(s);
  teeth(s, jaw);
  hoard(s);
  hayrick(s);
  hideLights(ctx, [-13, -3, -15, 13, 26, 19]);
  stand(ctx, [["skull", 0, 6, -6]]);
}
