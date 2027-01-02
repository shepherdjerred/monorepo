/** The text format of one exported piece. The generator and the previewer read it. */
import { BlockGrid, type Vec3 } from "@shepherdjerred/mc-build/core/grid.ts";
import type { Box, NamedSpot } from "@shepherdjerred/mc-build/dsl/types.ts";

export type Piece = {
  min: Vec3;
  grid: BlockGrid;
  clears: Box[];
  spots: NamedSpot[];
};

/** Header, clears, named spots if there are any, palette, then `index*count` runs in YZX order. */
export function encode(piece: Piece): string {
  const grid = piece.grid.compacted();
  const runs: string[] = [];
  let last = -1;
  let count = 0;
  for (const value of grid.data) {
    if (value === last) {
      count += 1;
      continue;
    }
    if (count > 0) runs.push(`${last.toString()}*${count.toString()}`);
    last = value;
    count = 1;
  }
  runs.push(`${last.toString()}*${count.toString()}`);
  const { min } = piece;
  const { size } = grid;
  return [
    "sky1",
    `min ${[min.x, min.y, min.z].join(" ")}`,
    `size ${[size.x, size.y, size.z].join(" ")}`,
    `clears ${piece.clears.length.toString()}`,
    ...piece.clears.map((b) => [b.x, b.y, b.z, b.w, b.h, b.d].join(" ")),
    ...(piece.spots.length === 0
      ? []
      : [`spots ${piece.spots.length.toString()}`]),
    ...piece.spots.map((s) => [s.name, s.x, s.y, s.z].join(" ")),
    `palette ${grid.palette.length.toString()}`,
    ...grid.palette,
    runs.join(" "),
    "",
  ].join("\n");
}

function numbers(line: string | undefined): number[] {
  return (line ?? "")
    .split(" ")
    .filter((v) => /^-?\d+$/.test(v))
    .map(Number);
}

export function decode(text: string): Piece {
  const lines = text.split("\n");
  const vec = (line: string | undefined): Vec3 => {
    const [x = 0, y = 0, z = 0] = numbers(line);
    return { x, y, z };
  };
  if (lines[0] !== "sky1") throw new Error("Not a sky1 file");
  const min = vec(lines[1]);
  const size = vec(lines[2]);
  const clearCount = numbers(lines[3])[0] ?? 0;
  const clears = lines.slice(4, 4 + clearCount).map((line): Box => {
    const [x = 0, y = 0, z = 0, w = 0, h = 0, d = 0] = numbers(line);
    return { x, y, z, w, h, d };
  });
  const named = lines[4 + clearCount]?.startsWith("spots ") ?? false;
  const from = 5 + clearCount;
  const spotCount = named ? (numbers(lines[from - 1])[0] ?? 0) : 0;
  const spots = lines.slice(from, from + spotCount).map((line): NamedSpot => {
    const [name = ""] = line.split(" ");
    return { name, ...vec(line.slice(name.length)) };
  });
  const at = named ? from + spotCount : from - 1;
  const paletteCount = numbers(lines[at])[0] ?? 0;
  const palette = lines.slice(at + 1, at + 1 + paletteCount);
  const data = new Uint32Array(size.x * size.y * size.z);
  let cursor = 0;
  for (const run of (lines[at + 1 + paletteCount] ?? "").split(" ")) {
    const [value = 0, count = 0] = run.split("*").map(Number);
    data.fill(value, cursor, cursor + count);
    cursor += count;
  }
  if (cursor !== data.length) throw new Error("Truncated sky1 file");
  return {
    min,
    grid: BlockGrid.fromIndices(size, palette, data),
    clears,
    spots,
  };
}
