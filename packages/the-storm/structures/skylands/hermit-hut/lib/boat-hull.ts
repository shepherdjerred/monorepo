/**
 * The upturned hull, drawn as strakes counted down from the keel. Every strake
 * drops and narrows at the same stations, so they all run together to the bow.
 */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";

export const STERN = -6;
export const STEM = 8;
/** The line of the keel, and the front wall tucked under the gunwale. */
export const KEEL = -1;
export const WALL = 2;

type Station = { keel: number; front: number; rear: number };

/** Keel height, and how far each side has drawn in, from amidships forward. */
const BOW: readonly Station[] = [
  { keel: 8, front: 0, rear: 0 },
  { keel: 7, front: 0, rear: 0 },
  { keel: 7, front: 1, rear: 1 },
  { keel: 6, front: 1, rear: 2 },
  { keel: 5, front: 2, rear: 3 },
  { keel: 3, front: 3, rear: 4 },
  { keel: 1, front: 4, rear: 5 },
];
const MIDSHIPS: Station = { keel: 8, front: 0, rear: 0 };

/** Her quarters tuck in a little where they meet the transom. */
const TRANSOM: Station = { keel: 8, front: 1, rear: 1 };

const station = (x: number): Station =>
  x === STERN ? TRANSOM : (BOW[x - 2] ?? MIDSHIPS);

/** Half breadth of each strake down from the keel, on either side. */
const FRONT = [0, 2, 3, 4, 4, 4] as const;
const REAR = [0, 2, 3, 4, 5, 5, 5, 5, 5] as const;

/** The lowest row of planking on the propped-up front side. */
export const gunwale = (x: number): number =>
  Math.max(0, station(x).keel - FRONT.length + 1);

/** How far a strake reaches from the keel line at one side of a section. */
function reach(x: number, y: number, side: "front" | "rear"): number {
  if (x < STERN || x > STEM || y < 0) return -1;
  const at = station(x);
  const strakes: readonly number[] = side === "front" ? FRONT : REAR;
  const half = strakes[at.keel - y];
  if (half === undefined) return -1;
  return Math.max(0, half - at[side]);
}

/** Steps outward from the keel, and the edge of the strake on that side. */
function section(x: number, y: number, z: number) {
  const side = z > KEEL ? "front" : "rear";
  return { side, off: Math.abs(z - KEEL), edge: reach(x, y, side) } as const;
}

export function inHull(x: number, y: number, z: number): boolean {
  const { off, edge } = section(x, y, z);
  return off <= edge && y < station(x).keel;
}

/** Whether a cell lies inside the planking, where the navigator lives. */
function inHold(x: number, y: number, z: number): boolean {
  const { off, edge } = section(x, y, z);
  const outward = z > KEEL ? z + 1 : z - 1;
  // The sections fore and aft must cover it too, or the steps leave holes.
  const ends = [x - 1, x + 1].every(
    (next) => inHull(next, y, outward) && inHull(next, y + 1, z),
  );
  return x > STERN && off < edge && y < station(x).keel - 1 && ends;
}

/** Copper at the gunwale and white above it, on the same line as the keel. */
function paint(x: number, y: number, side: "front" | "rear"): Paint {
  const strake = y - (side === "front" ? gunwale(x) : 0);
  if (strake === 0) return COPPER;
  return strake === 1 ? WHITE : SPRUCE;
}

type Paint = { full: string; stairs: string };
const COPPER: Paint = {
  full: "waxed_weathered_cut_copper",
  stairs: "waxed_weathered_cut_copper_stairs",
};
const WHITE: Paint = { full: "smooth_quartz", stairs: "smooth_quartz_stairs" };
const SPRUCE: Paint = { full: "spruce_planks", stairs: "spruce_stairs" };

/** Planks one cell of the shell, rounding each strake the next one steps in from. */
function shell(ctx: BuildContext, x: number, y: number, z: number): void {
  const { side, off, edge } = section(x, y, z);
  const outer = off === edge && off > 0;
  const { full, stairs } = outer ? paint(x, y, side) : SPRUCE;
  const crown = y === station(x).keel - 1;
  if (!outer || (!crown && reach(x, y + 1, side) === edge))
    ctx.set(x, y, z, full);
  else if (crown) ctx.set(x, y, z, "spruce_slab[type=bottom]");
  else {
    const ascend = side === "front" ? "back" : "front";
    ctx.set(x, y, z, ctx.mat.stairs(stairs, { ascend }));
  }
}

export function hull(ctx: BuildContext): void {
  for (const [x, y, z] of cellsIn([STERN, 0, -6, STEM, 8, 3])) {
    if (!inHull(x, y, z)) continue;
    if (inHold(x, y, z)) ctx.set(x, y, z, ctx.AIR);
    else shell(ctx, x, y, z);
  }
  keel(ctx);
}

/** One block proud of the planks, level aft, then curving down into the grass. */
function keel(ctx: BuildContext): void {
  const { mat } = ctx;
  for (let x = STERN; x <= STEM; x += 1) {
    const top = station(x).keel;
    const next = x === STEM ? 0 : station(x + 1).keel;
    for (let y = next; y < top; y += 1)
      ctx.set(x, y, KEEL, mat.axis("dark_oak_log", "y"));
    ctx.set(
      x,
      top,
      KEEL,
      next < top
        ? mat.stairs("dark_oak_stairs", { ascend: "left" })
        : mat.axis("dark_oak_log", "x"),
    );
  }
}
