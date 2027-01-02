/** The fallen frame of the gas bag: a cage of ribs the ship hangs in. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import type {
  Cell,
  Pose,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { toWorld } from "./rig.ts";
import { YARD } from "./ship.ts";

/** Its length along z, the spacing of its ribs, and its widest rib. */
const CAGE = { z0: -25, z1: 25, step: 7, half: 21, high: 42 } as const;
const WOOD = "stripped_spruce_wood";

/** Outline of the bag: half width at a place along it and a height. */
function ribAt(z: number, y: number): number {
  const middle = (CAGE.z0 + CAGE.z1) / 2;
  const t = (z - middle) / ((CAGE.z1 - CAGE.z0) / 2 + 5);
  const size = Math.sqrt(Math.max(0, 1 - t * t));
  const up = y / (CAGE.high * (0.45 + 0.55 * size));
  return up >= 1 ? -1 : CAGE.half * size * Math.sqrt(1 - up ** 2.4);
}

/** Height each rib has snapped at, on the left and on the right. */
const WHOLE = 99;
const SNAPPED: readonly (readonly [left: number, right: number])[] = [
  [7, 12],
  [WHOLE, 19],
  [WHOLE, WHOLE],
  [WHOLE, WHOLE],
  [WHOLE, WHOLE],
  [WHOLE, WHOLE],
  [24, WHOLE],
  [15, 5],
];
const ribOf = (z: number): number => Math.floor((z - CAGE.z0 + 1) / CAGE.step);

/** True where the rib before this place still stands at this height. */
function stands(x: number, y: number, rib: number): boolean {
  const [left, right] = SNAPPED[rib] ?? [0, 0];
  return y < (x < 0 ? left : right) + (Math.abs(x) % 2);
}

/** True in the shell of the bag, where each course touches the next. */
function inShell(x: number, y: number, z: number): boolean {
  const off = Math.abs(x);
  const out = ribAt(z, Math.max(0, y));
  const over = ribAt(z, Math.max(0, y) + 1);
  return off <= out && (off > out - 1.2 || off > over - 1);
}

/** What is left between two ribs: a stringer, a rag of cloth, or nothing. */
function between(ctx: BuildContext, [x, y, z]: Cell): Material | null {
  if (y === 15 || Math.abs(x) < 1) return `${WOOD}[axis=z]`;
  const torn = ctx.noise(x * 0.8 + y, z + y * 0.6, { scale: 7, salt: 8 });
  const hem = 25 + 7 * torn + 4 * Math.sin(z * 0.8);
  if (y <= hem || torn >= 0.62) return null;
  if (y < hem + 4) return "cyan_wool";
  return y < hem + 5 ? "orange_wool" : "white_wool";
}

/** Ribs every few blocks, tied by a spine and stringers, with rags of cloth. */
export function cage(ctx: BuildContext): void {
  const [x0, y0, , x1, y1, z1] = YARD;
  for (const [x, y, z] of cellsIn([x0, y0, CAGE.z0 - 1, x1, y1, z1])) {
    // The site is round: no foot stands outside it.
    if (Math.hypot(x, z) > 28) continue;
    const k = ribOf(z);
    if (!inShell(x, y, z) || !stands(x, y, k)) continue;
    if (ctx.get(x, y, z) !== ctx.KEEP) continue;
    const rib = (z - CAGE.z0 + 1) % CAGE.step < 2;
    if (rib) ctx.set(x, y, z, `${WOOD}[axis=y]`);
    const block = rib || !stands(x, y, k + 1) ? null : between(ctx, [x, y, z]);
    if (block !== null) ctx.set(x, y, z, block);
  }
}

/** One chain from a rail up to the frame, if that still stands there. */
function chain(ctx: BuildContext, [x, y, z]: Cell): void {
  const links: number[] = [];
  for (let v = y; v <= YARD[4]; v += 1) {
    const block = ctx.get(x, v, z);
    if (v > y && /wood|wool/u.test(block)) {
      for (const at of links) ctx.set(x, at, z, "iron_chain[axis=y]");
      return;
    }
    if (block === ctx.KEEP) links.push(v);
  }
}

/** Her rigging, from both rails. */
export function chains(ctx: BuildContext, pose: Pose): void {
  for (const w of [-19, -12, -5, 2, 9, 16])
    for (const side of [-1, 1]) chain(ctx, toWorld(pose, [side * 5.5, 2, w]));
}
