/** Twin chains between mooring posts: the rail round every edge over the drop. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import { onPiers, onQuay } from "./quay.ts";
import { empty, type Style } from "./style.ts";

/** The land's end of the rail; beyond it the quay meets the ground. */
const LANDWARD = -4;

const onPort = (x: number, z: number): boolean => onQuay(x, z) || onPiers(x, z);

/** The piers, and the bastion the main one grows from, have the low rail. */
const isTimber = (x: number, z: number): boolean =>
  onPiers(x, z) || (z > 0 && x >= -3 && x <= 9);

/** Left open for the airship's gangway. */
const isGangway = (x: number, z: number): boolean =>
  x === 8 && z >= 26 && z <= 28;

/** Loading gates under the crane's hook. */
const isGate = (x: number, z: number): boolean =>
  x === -20 && z >= 9 && z <= 12;

type Kind = "post" | "x" | "z" | "gate";

/** A drop straight ahead along x, along z, or both. */
function drops(x: number, z: number) {
  return {
    x: !onPort(x + 1, z) || !onPort(x - 1, z),
    z: !onPort(x, z + 1) || !onPort(x, z - 1),
  };
}

/** Whether a cell only touches the drop at a corner, where two runs meet. */
function isInnerCorner(x: number, z: number): boolean {
  return [
    [1, 1],
    [1, -1],
    [-1, 1],
    [-1, -1],
  ].some(([dx = 0, dz = 0]) => !onPort(x + dx, z + dz));
}

/** Cells that frame the gangway or a loading gate. */
const besideOpening = (x: number, z: number): boolean =>
  [z + 1, z - 1].some((next) => isGangway(x, next) || isGate(x, next));

/** What stands on a cell of the port's edge; null away from it. */
function railAt(x: number, z: number): Kind | null {
  if (isGangway(x, z) || !onPort(x, z)) return null;
  if (isGate(x, z)) return "gate";
  const open = drops(x, z);
  if (!open.x && !open.z) return isInnerCorner(x, z) ? "post" : null;
  if (z === LANDWARD || open.x === open.z) return "post";
  const along = open.x ? z : x;
  if (besideOpening(x, z) || along % 4 === 0) return "post";
  return open.x ? "z" : "x";
}

/**
 * On the stone quay, two chains between tall posts: one chain alone is lower
 * than a step, so a walker goes straight over it. On the timber piers, a fence
 * between bollards, low enough to see the town across.
 */
export function rails(ctx: BuildContext, s: Style): void {
  const post = ctx.mat.axis(s.frame, "y");
  const cap = "waxed_oxidized_cut_copper_slab";
  for (const [x, , z] of cellsIn([-23, 0, LANDWARD, 23, 0, 30])) {
    const kind = railAt(x, z);
    if (kind === null || !empty(ctx, x, 0, z)) continue;
    if (kind === "gate")
      ctx.set(x, 0, z, ctx.mat.block("spruce_fence_gate", { facing: "west" }));
    else if (isTimber(x, z))
      column(ctx, [x, z], kind === "post" ? [post, cap] : ["spruce_fence"]);
    else if (kind === "post") column(ctx, [x, z], [post, post, cap]);
    else {
      const chain = ctx.mat.axis("iron_chain", kind);
      column(ctx, [x, z], [chain, chain]);
    }
  }
}

/** Stacks blocks from the ground up, around anything already there. */
function column(
  ctx: BuildContext,
  [x, z]: readonly [x: number, z: number],
  blocks: readonly string[],
): void {
  for (const [y, block] of blocks.entries())
    if (empty(ctx, x, y, z)) ctx.set(x, y, z, block);
}
