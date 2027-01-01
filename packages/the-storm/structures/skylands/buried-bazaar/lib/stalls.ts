/** The stalls: a counter in an arch, an awning over it and goods behind. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { lantern } from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import { archway, BACK, PALE, spot, TRIM, type Niche } from "./stone.ts";

type Good = readonly [u: number, v: number, w: number, block: string];
type Trade = { awning: string; goods: readonly Good[] };

/** `@out` in a block is turned to face the customer. */
const TRADES = {
  rugs: {
    awning: "red_wool",
    goods: [
      [-1, 1, 0, "red_carpet"],
      [0, 1, 0, "orange_carpet"],
      [-1, 0, 2, "red_wool"],
      [-1, 1, 2, "cyan_wool"],
      [0, 0, 2, "orange_wool"],
      [1, 0, 2, "white_wool"],
      [1, 1, 2, "brown_wool"],
      [0, 1, 2, "loom[facing=@out]"],
    ],
  },
  pots: {
    awning: "cyan_wool",
    goods: [
      [-1, 1, 0, "decorated_pot[facing=@out]"],
      [0, 1, 0, "flower_pot"],
      [-1, 0, 2, "terracotta"],
      [-1, 1, 2, "decorated_pot[facing=@out]"],
      [0, 0, 2, "decorated_pot[facing=@out]"],
      [1, 0, 2, "terracotta"],
      [1, 1, 2, "decorated_pot[facing=@out]"],
    ],
  },
  spices: {
    awning: "orange_wool",
    goods: [
      [-1, 1, 0, "yellow_carpet"],
      [0, 1, 0, "brown_carpet"],
      [-1, 0, 2, "barrel[facing=up]"],
      [-1, 1, 2, "orange_carpet"],
      [0, 0, 2, "composter[level=5]"],
      [1, 0, 2, "barrel[facing=up]"],
      [1, 1, 2, "red_carpet"],
    ],
  },
  maps: {
    awning: "blue_wool",
    goods: [
      [0, 1, 0, "candle[candles=3]"],
      [-1, 0, 2, "bookshelf"],
      [
        -1,
        1,
        2,
        "chiseled_bookshelf[facing=@out,slot_0_occupied=true,slot_3_occupied=true]",
      ],
      [0, 0, 2, "cartography_table"],
      [1, 0, 2, "bookshelf"],
      [1, 1, 2, "bookshelf"],
    ],
  },
  copper: {
    awning: "green_wool",
    goods: [
      [-1, 1, 0, "waxed_copper_bulb"],
      [0, 1, 0, "waxed_copper_grate"],
      [-1, 0, 2, "waxed_cut_copper"],
      [-1, 1, 2, "waxed_exposed_copper_grate"],
      [0, 0, 2, "smithing_table"],
      [1, 0, 2, "waxed_weathered_cut_copper"],
      [1, 1, 2, "waxed_oxidized_copper_bulb"],
    ],
  },
  fruit: {
    awning: "yellow_wool",
    goods: [
      [-1, 1, 0, "melon"],
      [0, 1, 0, "cake"],
      [-1, 0, 2, "hay_block"],
      [-1, 1, 2, "pumpkin"],
      [0, 0, 2, "composter[level=2]"],
      [1, 0, 2, "melon"],
      [1, 1, 2, "melon"],
    ],
  },
} satisfies Record<string, Trade>;
export type TradeName = keyof typeof TRADES;

/** `niche.at` is the middle of the arch, at the height you stand on. */
export function stall(ctx: BuildContext, niche: Niche, name: TradeName): void {
  const trade: Trade = TRADES[name];
  for (const [u, v, w] of cellsIn([-2, -1, 1, 2, 3, 3])) {
    const shell = Math.abs(u) === 2 || v < 0 || v === 3 || w === 3;
    ctx.set(...spot(niche, u, v, w), shell ? PALE : ctx.AIR);
  }
  archway(ctx, niche, 1);
  for (const u of [-1, 0]) ctx.set(...spot(niche, u, 0, 0), "dark_oak_planks");
  for (const u of [-2, -1, 0, 1, 2])
    ctx.set(
      ...spot(niche, u, 3, -1),
      u % 2 === 0 ? trade.awning : "white_wool",
    );
  const out = BACK[niche.into];
  for (const [u, v, w, block] of trade.goods)
    ctx.set(...spot(niche, u, v, w), block.replace("@out", out));
  lantern(ctx, spot(niche, 0, 2, 1), true);
}

/** A stall its owner closed for good: the arch is bricked up behind a bench. */
export function shut(ctx: BuildContext, niche: Niche): void {
  archway(ctx, niche, 1);
  for (const [u, v] of cellsIn([-1, 0, 0, 1, 2, 0]))
    ctx.set(...spot(niche, u, v, 1), v === 0 ? TRIM : "mud_bricks");
  for (const u of [-1, 0, 1])
    ctx.set(
      ...spot(niche, u, 0, 0),
      `smooth_sandstone_stairs[facing=${niche.into}]`,
    );
}
