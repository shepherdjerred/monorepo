import type { EdgeDir, HexDef } from "#engine/types/state.ts";

const DIRECTIONS: Readonly<Record<string, readonly EdgeDir[]>> = {
  ArrowRight: ["E"],
  ArrowLeft: ["W"],
  ArrowUp: ["NW", "NE"],
  ArrowDown: ["SE", "SW"],
};

/** Shift chooses the other diagonal on a point-topped hex grid. */
export function neighborForKey(hex: HexDef, key: string, shift: boolean) {
  const directions = DIRECTIONS[key];
  if (!directions) return;
  const ordered = shift ? [...directions].reverse() : directions;
  return ordered
    .map((direction) => hex.neighbors[direction])
    .find((id) => id !== undefined);
}
