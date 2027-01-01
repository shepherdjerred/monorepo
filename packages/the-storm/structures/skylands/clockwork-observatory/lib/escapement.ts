/** The escapement: one tooth at a time, a pendulum lets the whole house turn. */
import { gear } from "./gear.ts";
import type { Brush } from "./paint.ts";
import type { Room } from "./storey.ts";
import { BULB, COPPER, CUT, DARK } from "./stuff.ts";

const HUB = [-1, 21, 3] as const;

/** The pendulum hangs still, a little to one side, as it stopped. */
function pendulum(b: Brush): void {
  for (let i = 0; i <= 24; i += 1) {
    const s = i / 24;
    const [x, y] = [Math.round(-1 + s * 5), Math.round(25 - s * 6)];
    b.put(x, y, 7, CUT);
    b.put(x, Math.max(18, y - 1), 7, CUT);
  }
  b.paint({ x: [1, 7], y: [16, 22], z: [6, 8] }, ({ x, y, z }) => {
    const d = Math.hypot(x - 4, y - 19);
    if (d > 2.4 || (z !== 7 && d > 1.5)) return null;
    return d > 1.5 ? COPPER : "honeycomb_block";
  });
}

/** The anchor: an arch over the wheel with a claw at each end. */
function anchor(b: Brush): void {
  b.paint({ x: [-6, 4], y: [20, 25], z: [4, 4] }, ({ x, y }) => {
    const d = Math.hypot(x + 1, (y - 20) * 1.05);
    return d > 4.3 && d < 5.9 && y > 21 ? "waxed_oxidized_copper" : null;
  });
  b.paint(
    { x: [-1, -1], y: [25, 25], z: [2, 7] },
    () => "waxed_oxidized_copper",
  );
}

export const escapement: Room = {
  floor: ({ r, bearing }) => {
    if (r > 10) return DARK;
    // The swing of the pendulum is marked in degrees on the floor.
    const mark =
      r > 7 && Math.abs(bearing) < 60 && Math.round(bearing) % 12 === 0;
    return mark ? "waxed_cut_copper" : "smooth_stone";
  },
  wall: ({ y }) => (y % 4 === 0 ? CUT : "bricks"),
  fit: (b) => {
    b.paint({ x: [-1, 1], y: [16, 25], z: [-1, 1] }, () => DARK);
    b.paint({ x: [-1, -1], y: [21, 21], z: [2, 4] }, () => DARK);
    gear(b, {
      at: HUB,
      plane: "front",
      radius: 3.7,
      rim: "waxed_exposed_copper",
      teeth: 12,
      turn: 8,
      spokes: 4,
    });
    anchor(b);
    pendulum(b);
    for (const [x, z] of [
      [-5, 8],
      [-9, 3],
      [5, -8],
      [-4, -9],
    ] as const)
      b.put(x, 16, z, BULB);
    b.put(0, 16, -9, "barrel[facing=up]");
    b.put(1, 16, -9, "chest[facing=south]");
    b.put(0, 17, -9, "lantern");
    b.put(-1, 16, -7, "spruce_stairs[facing=south,half=bottom]");
  },
};
