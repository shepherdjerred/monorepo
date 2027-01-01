/** One farm for each style, drawn from a plan of letters. All fit an 11x11 lot. */
import type {
  BuildContext,
  BuildProgram,
} from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import { LAMP, pillar, type Place } from "./ground.ts";
import {
  greenhouse,
  oasis,
  scarecrow,
  trellis,
  windPump,
} from "./farm-works.ts";
import { variant } from "./home.ts";
import { safeLight } from "./lights.ts";
import type { Style } from "./style.ts";

/**
 * `#` border, `L` lamp on the border, `1`-`3` crops, `~` water, `.` path,
 * `=` planks over water, `C` composter, `H` hay, `M` melon or pumpkin.
 */
type Farm = {
  plan: readonly string[];
  border: readonly Material[];
  lamp: readonly Material[];
  path: string;
  crops: readonly [string, string, string];
  fruit: string;
  /** Whatever stands over the beds. */
  extra: (place: Place) => void;
};

const HALF = 5;
const GROWTH = { beetroots: 3 } as const;

function crop({ ctx }: Place, id: string, x: number, z: number): string {
  const full = id === "beetroots" ? GROWTH.beetroots : 7;
  const grown = ctx.noise(x, z, { scale: 3, salt: 17 }) * (full + 2) + 1;
  const age = Math.max(1, Math.min(full, Math.round(grown)));
  return `${id}[age=${age.toString()}]`;
}

function cell(
  place: Place,
  farm: Farm,
  at: readonly [string, number, number],
): void {
  const { ctx, palette } = place;
  const [mark, x, z] = at;
  if (mark === " ") return;
  const edge = mark === "#" || mark === "L";
  ctx.set(x, -3, z, edge ? palette.base : "dirt");
  ctx.set(x, -2, z, edge ? palette.base : "dirt");
  const marks: Record<string, readonly [Material, ...Material[]]> = {
    "#": [palette.base, ...farm.border],
    L: [palette.base, ...farm.lamp],
    "~": ["water"],
    "=": [`${palette.slab}[type=top,waterlogged=true]`],
    ".": [farm.path],
    C: ["dirt", "composter[level=4]"],
    H: ["dirt", "hay_block[axis=y]", "hay_block[axis=x]"],
    M: ["dirt", farm.fruit],
  };
  const shift = Number(mark);
  const id = farm.crops[(shift - 1) % 3] ?? "wheat";
  const blocks = marks[mark] ?? ["farmland[moisture=7]", crop(place, id, x, z)];
  pillar(ctx, [x, -1, z], blocks);
}

export const farm =
  (style: (ctx: BuildContext) => Style, plot: Farm): BuildProgram =>
  (ctx) => {
    const place = { ctx, palette: style(ctx).palette };
    const shift = variant(ctx, 2);
    const [a, b, c] = plot.crops;
    const sown: Farm = shift === 0 ? plot : { ...plot, crops: [c, a, b] };
    for (const [row, marks] of plot.plan.entries())
      for (const [column, mark] of marks.split("").entries())
        cell(place, sown, [mark, column - HALF, row - HALF]);
    plot.extra(place);
    safeLight(ctx, [-7, -4, -7, 7, 14, 7]);
  };

const FENCED = [
  "L####L####L",
  "#1111.2222#",
  "#1111.2222#",
  "#1111.2222#",
  "#~~~~=~~~~#",
  "#3333.1111#",
  "#3333.1111#",
  "#3333.1111#",
  "#.........#",
  "#C.H....MM#",
  "L###...###L",
] as const;

export const FARMS = {
  temperate: {
    plan: FENCED,
    border: ["dark_oak_fence"],
    lamp: ["stone_brick_wall", "dark_oak_fence", LAMP],
    path: "dirt_path",
    crops: ["wheat", "carrots", "potatoes"],
    fruit: "pumpkin",
    extra: scarecrow,
  },
  growth: {
    // Long paddies with water on both sides of every bed.
    plan: [
      "L#########L",
      "#.........#",
      "#11~22~33.#",
      "#11~22~33.#",
      "#11=22=33.#",
      "#11~22~33.#",
      "#11~22~33.#",
      "#11~22~33.#",
      "#.........#",
      "#C.......M#",
      "L###...###L",
    ],
    border: ["bamboo_fence"],
    lamp: ["bamboo_block[axis=y]", "bamboo_fence", LAMP],
    path: "packed_mud",
    crops: ["wheat", "beetroots", "carrots"],
    fruit: "melon",
    extra: trellis,
  },
  frost: {
    plan: [
      "###########",
      "#111...222#",
      "#111...222#",
      "#111...222#",
      "#~~~...~~~#",
      "#333...111#",
      "#333...111#",
      "#333...111#",
      "#C.......H#",
      "####...####",
      "    ...    ",
    ],
    border: ["cobbled_deepslate"],
    lamp: ["cobbled_deepslate"],
    path: "coarse_dirt",
    crops: ["potatoes", "beetroots", "carrots"],
    fruit: "pumpkin",
    extra: greenhouse,
  },
  ruins: {
    plan: [
      "L#########L",
      "#M..~~.111#",
      "#...~~.111#",
      "#222~~.111#",
      "#222~~.....",
      "#222~~.333#",
      "#222~~.333#",
      "#222~~.333#",
      "#.........#",
      "#C.......M#",
      "L###...###L",
    ].map((row) => row.replace(/\.$/u, "#")),
    border: ["mud_bricks", "mud_brick_slab[type=bottom]"],
    lamp: ["cut_sandstone", "cut_sandstone", LAMP],
    path: "smooth_sandstone",
    crops: ["wheat", "beetroots", "wheat"],
    fruit: "melon",
    extra: oasis,
  },
  storm: {
    plan: FENCED,
    border: ["cobbled_deepslate_wall"],
    lamp: [
      "deepslate_bricks",
      "deepslate_brick_wall",
      "waxed_exposed_copper_bulb[lit=true]",
    ],
    path: "coarse_dirt",
    crops: ["potatoes", "beetroots", "potatoes"],
    fruit: "pumpkin",
    extra: windPump,
  },
} as const satisfies Record<string, Farm>;
