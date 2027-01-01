/** Loose things aboard, and the ground around her. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import { bare, stow } from "./ship.ts";

export const VAULT = "vault[facing=south,ominous=false,vault_state=inactive]";
export const CHEST = "chest[facing=south,type=single]";
export const LOG = "dark_oak_log";

const GOODS: readonly Material[] = [
  "barrel[facing=up]",
  "orange_wool",
  "hay_block[axis=y]",
  "barrel[facing=east]",
  "white_wool",
  "hay_block[axis=x]",
  "barrel[facing=south]",
];

/** Cargo thrown into a heap: columns on solid floor, higher in the middle. */
export function heap(
  ctx: BuildContext,
  [x, y, z]: readonly [x: number, y: number, z: number],
  columns: readonly (readonly [dx: number, dz: number, high: number])[],
): void {
  for (const [i, [dx, dz, high]] of columns.entries()) {
    if (bare(ctx, x + dx, y - 1, z + dz)) continue;
    for (let k = 0; k < high; k += 1)
      stow(
        ctx,
        [x + dx, y + k, z + dz],
        GOODS[(i * 3 + k * 2) % 7] ?? "hay_block",
      );
  }
}

/** Earth thrown out by the crash: a pit with walkable sides. */
export function crater(
  ctx: BuildContext,
  at: readonly [x: number, z: number],
  size: readonly [rx: number, rz: number, deep: number],
): void {
  const [cx, cz] = at;
  const [rx, rz, deep] = size;
  for (const [dx, , dz] of cellsIn([-rx, 0, -rz, rx, 0, rz])) {
    const rough = ctx.noise(cx + dx, cz + dz, { scale: 3, salt: 11 }) * 0.16;
    const r = Math.hypot(dx / (rx + 0.5), dz / (rz + 0.5)) + rough;
    if (r >= 1) continue;
    const floor = -1 - Math.min(deep, Math.round((1 - r) * deep * 2.2));
    const [x, z] = [cx + dx, cz + dz];
    // The middle goes right down, so the whole pit stands on something.
    const bottom = dx === 0 && dz === 0 ? -6 : Math.max(-6, floor - 1);
    dig(ctx, [x, z], floor, bottom);
  }
}

/** One column of a pit: open down to `floor`, and churned earth below. */
function dig(
  ctx: BuildContext,
  [x, z]: readonly [x: number, z: number],
  floor: number,
  bottom: number,
): void {
  for (let y = floor + 1; y < 0; y += 1)
    if (bare(ctx, x, y, z)) ctx.set(x, y, z, ctx.AIR);
  const earth = (x * 3 + z * 5) % 4 === 0 ? "rooted_dirt" : "coarse_dirt";
  for (let y = floor; y >= bottom; y -= 1)
    if (ctx.get(x, y, z) === ctx.KEEP) ctx.set(x, y, z, earth);
}

/** Broken timbers and plates on the grass round about. */
export function litter(
  ctx: BuildContext,
  things: readonly (readonly [x: number, z: number, block: string])[],
): void {
  for (const [x, z, block] of things) {
    if (ctx.get(x, 0, z) !== ctx.KEEP) continue;
    ctx.set(x, 0, z, block);
  }
}
