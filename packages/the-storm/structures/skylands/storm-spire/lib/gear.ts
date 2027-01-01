/** Storm gear that more than one storey carries on its outside. */
import { COPPER, type Pen, type Side } from "./pen.ts";

/** A ceramic disc threaded on an arm. */
function insulator(p: Pen, x: number, y: number): void {
  for (let v = -2; v <= 2; v += 1)
    for (let z = -2; z <= 2; z += 1)
      if (Math.hypot(v, z) <= 2.3 && Math.hypot(v, z) > 0)
        p.put(x, y + v, z, "smooth_quartz");
}

/**
 * A catcher arm: a copper beam through ceramic discs, with a rod at the end.
 * The spire's outline at a distance depends on these.
 */
export function catcher(
  p: Pen,
  side: Side,
  shape: { y: number; reach: number; rod: number },
): void {
  const { y, reach, rod } = shape;
  const tip = reach * side;
  for (let d = 10; d <= reach; d += 1) {
    p.put(d * side, y, 0, COPPER);
    if (d === 13 || d === 16) insulator(p, d * side, y);
  }
  for (let i = 1; i <= rod; i += 1)
    p.put(tip, y + i, 0, i < rod ? COPPER : "waxed_lightning_rod[facing=up]");
  p.glow(tip - side, y + 1, 0);
  p.put(tip, y - 1, 0, COPPER);
  p.put(tip, y - 2, 0, "waxed_lightning_rod[facing=down]");
}

/** Tall violet slits, one block wide, at the given bearings of a round wall. */
export function slits(
  p: Pen,
  spots: readonly (readonly [number, number])[],
  ys: readonly [number, number],
): void {
  for (const [x, z] of spots) {
    p.fill([x, x], ys, [z, z], "purple_stained_glass");
    p.put(x, ys[0] - 1, z, COPPER);
    p.put(x, ys[1] + 1, z, COPPER);
  }
}
