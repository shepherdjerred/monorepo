/** What the storm aims at in every room, and the rods that take its place. */
import { ROOM, type Pen } from "./pen.ts";

/** A rod that hangs from the ceiling: its column, and the feet of who is under it. */
type Rod = readonly [x: number, z: number, feet: number];

/** Names the floor cells where lightning may strike, `apart` from each other. */
export function strikes(p: Pen, apart: number, feet = 0): void {
  for (let x = -8; x <= 8; x += apart)
    for (let z = -8; z <= 8; z += apart)
      if (Math.hypot(x, z) < ROOM - 0.8 && p.stands(x, feet, z))
        p.spot("strike", x, feet, z);
}

/** Hangs lightning rods from the ceiling, each over a lit copper plate. */
export function rods(p: Pen, at: readonly Rod[]): void {
  for (const [x, z, feet] of at) {
    if (!p.stands(x, feet, z))
      throw new Error(`Nobody can stand under the rod at ${[x, z].join(" ")}`);
    p.put(x, feet - 1, z, "waxed_copper_bulb[lit=true]");
    p.put(x, feet + 3, z, "waxed_lightning_rod[facing=down]");
    const open = (y: number) => p.ctx.get(x, y + p.dy, z) === p.air;
    for (let y = feet + 4; open(y); y += 1) p.put(x, y, z, "iron_chain");
    p.spot("rod", x, feet, z);
  }
}
