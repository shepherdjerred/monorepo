/** The lens shop: great lenses on stands, and the wheel that ground them. */
import type { Brush } from "./paint.ts";
import type { Room } from "./storey.ts";
import { COPPER, CUT, PALE } from "./stuff.ts";

/** A lens in a copper ring on a foot, standing across the light. */
function lens(
  b: Brush,
  [x, y, z]: readonly [number, number, number],
  radius: number,
  glass: string,
): void {
  const n = Math.ceil(radius + 1);
  b.paint({ x: [x - n, x + n], y: [16, y + n], z: [z, z] }, (c) => {
    const d = Math.hypot(c.x - x, c.y - y);
    if (d <= radius) return glass;
    if (d <= radius + 1.1) return CUT;
    return c.y < y && Math.abs(c.x - x) < 1.5 ? COPPER : null;
  });
}

/** A round grindstone table with a half made lens on it. */
function grinder(b: Brush): void {
  b.paint({ x: [-7, -1], y: [16, 17], z: [-9, -3] }, ({ x, y, z }) => {
    const d = Math.hypot(x + 4, z + 6);
    if (y === 17) return d < 1.6 ? "white_stained_glass" : null;
    return d < 2.5 ? "smooth_stone" : null;
  });
  b.put(-1, 16, -7, "grindstone[face=floor,facing=west]");
  b.put(0, 16, -10, "barrel[facing=up]");
  b.put(0, 17, -10, "lantern");
  b.put(2, 16, -10, "chest[facing=south]");
  for (const [x, block] of [
    [3, "light_blue_stained_glass"],
    [4, "white_stained_glass"],
  ] as const)
    b.put(x, 16, -9, block);
}

export const lenses: Room = {
  floor: ({ x, r }) => {
    if (Math.abs(x) < 2.5 && r < 10.5) return "calcite";
    return (Math.abs(x) + 1) % 4 === 0 ? "dark_oak_planks" : "spruce_planks";
  },
  wall: ({ y }) => (y < 19 ? "spruce_planks" : "white_terracotta"),
  fit: (b) => {
    b.paint({ x: [-1, 1], y: [16, 25], z: [-1, 1] }, ({ y }) =>
      y === 16 || y === 25 ? CUT : PALE,
    );
    lens(b, [0, 20, 8], 2.3, "light_blue_stained_glass");
    lens(b, [0, 20, 5], 3.3, "glass");
    // The screen on the pier, with the bright spot the lenses throw on it.
    b.paint({ x: [-2, 2], y: [18, 22], z: [2, 2] }, ({ x, y }) =>
      Math.hypot(x, y - 20) < 1.3 ? "ochre_froglight" : "white_concrete",
    );
    grinder(b);
    for (const [x, z] of [
      [-8, 5],
      [5, -7],
      [6, 7],
    ] as const) {
      b.put(x, 16, z, COPPER);
      b.put(x, 17, z, "sea_lantern");
    }
  },
};
