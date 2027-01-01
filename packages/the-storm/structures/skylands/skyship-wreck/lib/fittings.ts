/** Loose things aboard: cargo, lights, beds, and what the captain left. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import {
  lantern,
  porthole,
  type Cell,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { bare, bulkhead, stow, type Piece } from "./rooms.ts";

export const LOG = "dark_oak_log[axis=y]";

const GOODS: readonly Material[] = [
  "barrel[facing=up]",
  "orange_wool",
  "hay_block[axis=y]",
  "barrel[facing=east]",
  "white_wool",
  "hay_block[axis=x]",
  "barrel[facing=south]",
];

/** Cargo thrown into a heap: columns on solid floor, by how high they stand. */
export function heap(
  ctx: BuildContext,
  [x, y, z]: Cell,
  columns: readonly (readonly [dx: number, dz: number, high: number])[],
): void {
  for (const [i, [dx, dz, high]] of columns.entries()) {
    if (bare(ctx, [x + dx, y - 1, z + dz])) continue;
    for (let k = 0; k < high; k += 1)
      stow(
        ctx,
        [x + dx, y + k, z + dz],
        GOODS[(i * 3 + k * 2) % 7] ?? "hay_block",
      );
  }
}

/** A lantern on a chain from whatever is overhead. */
export function hang(ctx: BuildContext, [x, y, z]: Cell): void {
  let top = y + 1;
  while (top < y + 12 && bare(ctx, [x, top, z])) top += 1;
  if (top === y + 12) throw new Error("nothing to hang a lantern from");
  ctx.set(x, top, z, "dark_oak_log[axis=x]");
  for (let v = y + 1; v < top; v += 1) ctx.set(x, v, z, "iron_chain[axis=y]");
  lantern(ctx, [x, y, z], true);
}

/** Things set down one by one, each only where there is room and a floor. */
export function set(
  ctx: BuildContext,
  things: readonly (readonly [...Cell, Material])[],
): void {
  for (const [x, y, z, block] of things) stow(ctx, [x, y, z], block);
}

/** A bunk along z, its head towards the stern. */
export function bunk(ctx: BuildContext, [x, y, z]: Cell, colour: string): void {
  ctx.set(x, y, z, `${colour}_bed[part=head,facing=north]`);
  ctx.set(x, y, z + 1, `${colour}_bed[part=foot,facing=north]`);
}

/** The captain's strongroom: the vault between two candle stands. */
export function strongroom(
  ctx: BuildContext,
  [x, y, z]: Cell,
  facing: "south" | "north" = "south",
): void {
  const vault = { facing, ominous: "false", vault_state: "inactive" };
  const out = facing === "south" ? 1 : -1;
  ctx.set(x, y, z, ctx.mat.block("vault", vault));
  for (const dx of [-1, 1]) {
    ctx.set(x + dx, y, z, "dark_oak_planks");
    ctx.set(x + dx, y + 1, z, "candle[candles=3,lit=true]");
  }
  for (const dz of [1, 2, 3]) ctx.set(x, y, z + dz * out, "orange_carpet");
}

/** The strongroom at the after end of a cabin, under her porthole. */
export function sternWall(
  ctx: BuildContext,
  piece: Piece,
  [x, y, z]: Cell,
): void {
  bulkhead(ctx, piece, { z, y, high: 7 }, "smooth_quartz");
  porthole(ctx, [x, y + 4, z], "front", "yellow_stained_glass");
  strongroom(ctx, [x, y, z + 1]);
}

/** A chart table two long, with a light and a seat. */
export function charts(ctx: BuildContext, [x, y, z]: Cell): void {
  ctx.set(x, y, z, "cartography_table");
  ctx.set(x, y, z + 1, "dark_oak_planks");
  ctx.set(x, y + 1, z + 1, "candle[candles=2,lit=true]");
}

/** The cook's corner: a stove under a copper hood, and the long table. */
export function galley(
  ctx: BuildContext,
  [x, y, z]: Cell,
  table: readonly [x: number, z: number],
): void {
  for (const [dx, block] of [
    [-1, "smoker[facing=north,lit=false]"],
    [0, "smoker[facing=north,lit=false]"],
    [1, "water_cauldron[level=3]"],
  ] as const) {
    ctx.set(x + dx, y, z, block);
    if (dx < 1) ctx.set(x + dx, y + 2, z, "waxed_cut_copper");
  }
  for (let v = 3; v < 6; v += 1)
    stow(ctx, [x, y + v, z], "waxed_exposed_cut_copper");
  const [tx, tz] = table;
  for (let dz = 0; dz < 4; dz += 1) {
    ctx.set(tx, y, tz + dz, "spruce_planks");
    ctx.set(tx + 1, y, tz + dz, "spruce_stairs[facing=east]");
  }
  ctx.set(tx, y + 1, tz + 1, "cake[bites=2]");
  ctx.set(tx, y + 1, tz + 3, "white_candle[candles=2,lit=true]");
}

/** The lift boiler: a copper drum on its bed, with a stack and a fire door. */
export function boiler(ctx: BuildContext, [x, y, z]: Cell): void {
  for (const dx of [-1, 0, 1])
    for (const dz of [-1, 0, 1]) {
      const corner = dx !== 0 && dz !== 0;
      ctx.set(x + dx, y, z + dz, "waxed_cut_copper");
      for (const v of [1, 2])
        ctx.set(
          x + dx,
          y + v,
          z + dz,
          corner ? "waxed_exposed_cut_copper" : "waxed_chiseled_copper",
        );
    }
  ctx.set(x, y, z + 1, "blast_furnace[facing=south,lit=false]");
  for (let v = 3; v < 9 && bare(ctx, [x, y + v, z]); v += 1)
    ctx.set(x, y + v, z, "waxed_exposed_cut_copper");
}
