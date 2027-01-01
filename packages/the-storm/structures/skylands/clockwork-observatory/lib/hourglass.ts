/** The hour glass: four posts carry the telescope, and time has run out. */
import { EMPTY, type Brush } from "./paint.ts";
import type { Room } from "./storey.ts";
import { COPPER, CUT } from "./stuff.ts";

/** Radius of the glass by height: two bulbs and a narrow neck. */
function waist(y: number): number {
  return (
    0.9 + 3.3 * Math.sin((Math.PI * Math.abs(y - 20.5)) / 7.4 + 0.1) ** 0.8
  );
}

function glass(b: Brush): void {
  b.paint({ x: [-5, 5], y: [16, 25], z: [-5, 5] }, ({ x, y, z, r }) => {
    if (y === 16 || y === 25) return r < 5.3 ? CUT : null;
    if (Math.abs(x) === 3 && Math.abs(z) === 3) return COPPER;
    const wide = waist(y);
    if (r > wide) return null;
    const inner = Math.min(wide, waist(y - 1), waist(y + 1)) - 0.9;
    if (r > inner) return "glass";
    if (y > 20 && r < 0.5) return "light[level=15]";
    // All the sand lies below, in a heap. It is stone, so it cannot run.
    return y < 20 && r < 20.4 - y ? "smooth_sandstone" : EMPTY;
  });
}

export const hourglass: Room = {
  floor: ({ r, bearing }) => {
    if (r > 10) return "polished_blackstone";
    const ray = Math.floor((bearing + 180) / 15) % 2 === 0;
    return ray ? "red_sandstone" : "smooth_red_sandstone";
  },
  wall: ({ y, bearing }) => {
    const hour = Math.abs(Math.round(bearing)) % 30 < 3 && y > 21 && y < 24;
    return hour ? "yellow_terracotta" : "green_terracotta";
  },
  fit: (b) => {
    glass(b);
    for (const [x, z] of [
      [-6, 7],
      [6, 7],
      [-7, -6],
      [5, -8],
    ] as const) {
      b.put(x, 16, z, "polished_blackstone");
      b.put(x, 17, z, "lantern");
    }
    // Twelve small glasses on a shelf; someone kept count beside them.
    b.paint(
      { x: [-3, 3], y: [16, 16], z: [-10, -10] },
      () => "chiseled_sandstone",
    );
    for (const x of [-3, -2, -1, 1, 2])
      b.put(x, 17, -10, "yellow_stained_glass");
    b.put(0, 17, -10, "lantern");
    b.put(3, 17, -10, "barrel[facing=up]");
    b.put(-5, 16, -9, "chest[facing=south]");
  },
};
