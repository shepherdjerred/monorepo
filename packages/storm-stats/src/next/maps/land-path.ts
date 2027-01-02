/** SVG paths for claimed chunks, in block coordinates. */
export type Chunk = { readonly x: number; readonly z: number };

const BLOCKS = 16;

/** Every chunk as a square, to fill. */
export function fillPath(chunks: readonly Chunk[]): string {
  return chunks
    .map(
      ({ x, z }) =>
        `M${String(x * BLOCKS)} ${String(z * BLOCKS)}h${String(BLOCKS)}v${String(BLOCKS)}h-${String(BLOCKS)}z`,
    )
    .join("");
}

/** One side of a chunk, from its corner, across or down. */
const side = (x: number, z: number, run: "h" | "v") =>
  `M${String(x * BLOCKS)} ${String(z * BLOCKS)}${run}${String(BLOCKS)}`;

/** The sides no other chunk shares: the outline of the land. */
export function edgePath(chunks: readonly Chunk[]): string {
  const held = new Set(chunks.map(({ x, z }) => `${String(x)} ${String(z)}`));
  const free = (x: number, z: number) => !held.has(`${String(x)} ${String(z)}`);
  return chunks
    .flatMap(({ x, z }) => [
      ...(free(x, z - 1) ? [side(x, z, "h")] : []),
      ...(free(x, z + 1) ? [side(x, z + 1, "h")] : []),
      ...(free(x - 1, z) ? [side(x, z, "v")] : []),
      ...(free(x + 1, z) ? [side(x + 1, z, "v")] : []),
    ])
    .join("");
}

/** The middle of the land's extent. */
export function middle(chunks: readonly Chunk[]): Chunk {
  const xs = chunks.map(({ x }) => x);
  const zs = chunks.map(({ z }) => z);
  return {
    x: ((Math.min(...xs) + Math.max(...xs) + 1) / 2) * BLOCKS,
    z: ((Math.min(...zs) + Math.max(...zs) + 1) / 2) * BLOCKS,
  };
}
