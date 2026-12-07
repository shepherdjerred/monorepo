import type { FactionId } from "#engine/types/state.ts";

type PaintedHome = FactionId | "albion" | "togawa";
// Centers and nearby unmarked terrain swatches on the original 600-unit center plate.
const HOMES: readonly [PaintedHome, number, number, number, number][] = [
  ["albion", 209, 130, -39, 0],
  ["nordic", 351, 130, -10, -43],
  ["polania", 136, 255, -42, 17],
  ["rusviet", 470, 255, 43, 1],
  ["saxony", 135, 420, -40, 13],
  ["togawa", 468, 420, 43, 0],
  ["crimea", 254, 461, 0, 42],
];

export type BoardPlate =
  | "center"
  | "main"
  | "stitched"
  | { col: number; row: number };
export function homeArtPatches(
  image: CanvasImageSource,
  width: number,
  height: number,
  plate: BoardPlate,
) {
  // The low-resolution outer plate, the center plate and the native 4×2 mosaic
  // are separate scans of the same painting with different margins.
  const tile = typeof plate === "object" ? plate : null;
  const coords = (x: number, y: number) => {
    if (plate === "center") return { u: x / 600, v: y / 600 };
    if (plate === "main")
      return { u: (1039.3 + x * 0.573) / 2400, v: (450.6 + y * 0.5) / 1200 };
    const u = (180.5 + x * 0.429) / 600;
    const v = (43.5 + y * 0.428) / ((600 * 4) / 7);
    return tile ? { u: u * 4 - tile.col, v: v * 2 - tile.row } : { u, v };
  };
  return HOMES.flatMap(([faction, x, y, dx, dy]) => {
    const mid = coords(x, y);
    const edge = coords(x + 25, y + 25);
    const src = coords(x + dx, y + dy);
    if (mid.u < 0 || mid.v < 0 || mid.u > 1 || mid.v > 1) return [];
    const du = edge.u - mid.u,
      dv = edge.v - mid.v;
    const patch = document.createElement("canvas");
    patch.width = Math.max(16, Math.ceil(du * width * 2));
    patch.height = Math.max(16, Math.ceil(dv * height * 2));
    const ctx = patch.getContext("2d");
    if (!ctx) throw new Error("Could not paint the inactive home territory");
    const w = patch.width,
      h = patch.height;
    ctx.drawImage(
      image,
      (src.u - du) * width,
      (src.v - dv) * height,
      du * width * 2,
      dv * height * 2,
      0,
      0,
      w,
      h,
    );
    ctx.scale(w, h);
    ctx.globalCompositeOperation = "destination-in";
    const feather = ctx.createRadialGradient(0.5, 0.5, 0.37, 0.5, 0.5, 0.5);
    feather.addColorStop(0, "#000");
    feather.addColorStop(1, "transparent");
    ctx.fillStyle = feather;
    ctx.fillRect(0, 0, 1, 1);
    return [{ faction, canvas: patch, ...mid, width: du * 2, height: dv * 2 }];
  });
}
