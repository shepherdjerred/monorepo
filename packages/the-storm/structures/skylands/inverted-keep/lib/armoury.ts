import { armsAndForge } from "./arms.ts";
import { FACES, kit, oct, onFace, square, type Kit, type Part } from "./kit.ts";
import { cornerWindows, middleShell, slits } from "./middle.ts";
import {
  apron,
  arrival,
  stairHead,
  warderStair,
  type StairStyle,
} from "./stair.ts";
import { garrison } from "./posts.ts";
import { turrets } from "./turret.ts";

const STYLE: StairStyle = {
  tread: "dark_oak_slab",
  string: "dark_oak_planks",
  rail: "dark_oak_fence",
  post: "stripped_dark_oak_wood",
};

/** A ring of beaten earth for sparring, in a border of worn flags. */
function armouryFloor(x: number, z: number, d: number): string {
  if (d === 8 || square(x, z) === 3) return "polished_tuff";
  if (d < 8) return (x * 5 + z * 3) % 7 === 0 ? "mud_bricks" : "packed_mud";
  return (x + z) % 3 === 0 ? "cracked_stone_bricks" : "stone_bricks";
}
/** Green copper beams, from which the hoists hang. */
function armouryCeiling(x: number, z: number): string {
  const beam = Math.abs(x) % 5 === 4 || Math.abs(z) % 5 === 4;
  return beam ? "waxed_oxidized_cut_copper" : "polished_blackstone";
}

/** Archers' walk all round, two wide, and the bridge to it. */
function archersWalk(k: Kit): void {
  const { set } = k;
  k.each([-10, 10, -9, -8, -10, 10], (x, y, z) => {
    const d = oct(x, z);
    if (d > 10) return;
    const onBridge = Math.abs(x) <= 1 && z >= 3;
    const opening = onBridge || (z === -8 && [-5, -6].includes(x));
    if (y === -9 && (onBridge || d >= 8))
      set(x, y, z, d === 8 ? "stripped_dark_oak_wood" : "dark_oak_planks");
    else if (y === -8 && d === 8 && !opening) set(x, y, z, STYLE.rail);
  });
  for (const x of [-2, 2]) {
    k.box([x, x, -9, -9, 4, 7], "stripped_dark_oak_wood");
    k.box([x, x, -8, -8, 4, 7], STYLE.rail);
  }
  // The rail turns each cut corner through one more post, or it would gape.
  for (const x of [-7, 7]) {
    for (const z of [-7, 7]) {
      set(x, -9, z, "stripped_dark_oak_wood");
      set(x, -8, z, STYLE.rail);
    }
  }
  // Posts carry the edge of the walk, with a lamp on every other one.
  for (const face of FACES) {
    for (const u of [-6, 6]) {
      const [x, z] = onFace(face, u, 8);
      if (x === -6 && z === -8) continue;
      k.box([x, x, -16, -10, z, z], "stripped_dark_oak_wood");
    }
    for (const u of [-3, 3]) {
      const [x, z] = onFace(face, u, 9);
      k.pendant(x, -10, z, 1);
      const [hx, hz] = onFace(face, u * 2, 6);
      k.pendant(hx, -3, hz, 2);
    }
    const [x, z] = onFace(face, 8, 8);
    k.pendant(x, -10, z, 1);
  }
}

/** One step of the timber flight, with its strings and rails. */
function timberStep(k: Kit, i: number): void {
  const z = -8 + i;
  const y = -9 - i;
  for (const x of [-6, -5]) {
    k.set(x, y, z, k.stair("dark_oak_stairs", "back", "bottom"));
    if (y > -16) k.set(x, y - 1, z, "dark_oak_planks");
  }
  if (i === 0) return;
  for (const x of [-7, -4]) {
    // A string at the foot would be a step onto the rail of the stair head.
    k.set(x, y, z, y === -16 ? STYLE.rail : STYLE.string);
    // Two high, so it meets the rail of the walk at the head of the flight.
    k.box([x, x, y + 1, y + 2, z, z], STYLE.rail);
    if (i % 3 === 1) k.box([x, x, -16, y - 1, z, z], "stripped_dark_oak_wood");
  }
}

function outerWalls(k: Kit): void {
  const { m } = k;
  for (const face of FACES) {
    slits(k, face, { us: [-5, -2, 2, 5], y0: -7, y1: -5 });
    for (const u of [-4, 4]) {
      const [x, z] = onFace(face, u, 13);
      k.box([x, x, -15, -2, z, z], m.frame);
    }
  }
  k.lancet(
    "front",
    { u: 0, y0: -14, y1: -10, hw: 2 },
    { outer: 12, inner: 11, proud: true, frame: m.pale },
  );
  cornerWindows(k, [-14, -11], m.bars);
  cornerWindows(k, [-7, -4], m.bars);
}

/** Sparring floor below, archers' walk above, a turret on three sides. */
export const armoury: Part = (ctx, dy = 0) => {
  const k = kit(ctx, dy);
  middleShell(k, { floor: armouryFloor, ceiling: armouryCeiling });
  outerWalls(k);
  archersWalk(k);
  for (let i = 0; i < 8; i += 1) timberStep(k, i);
  arrival(k, STYLE, { open: true });
  apron(k, STYLE, true);
  stairHead(k, -16, STYLE, false);
  warderStair(k, -16, STYLE);
  turrets(k);
  armsAndForge(k);
  garrison(k, [
    [-6, 4],
    [6, 4],
    [5, -5],
    [0, -7],
  ]);
};
