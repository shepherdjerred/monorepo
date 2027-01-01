/** The temperate squares: brick, flower beds and market stalls. */
import { stack } from "./frame.ts";
import {
  basin,
  BELL,
  bench,
  type Column,
  disc,
  HUNG,
  LAMP,
  pave,
  pillar,
  type Place,
  turns,
} from "./ground.ts";
import { cone } from "./roofs.ts";
import { cover, type Square } from "./squares.ts";

function greenPaving(place: Place): void {
  const { ctx } = place;
  const worn = ctx.mat.noise(
    [
      ["cobblestone", 4],
      ["stone_bricks", 4],
      ["andesite", 2],
      ["mossy_cobblestone", 1],
    ],
    { scale: 2 },
  );
  pave(place, (x, z, r) => {
    if (r > 6.6 && r < 7.6) return "bricks";
    return Math.abs(x) < 1 || Math.abs(z) < 1 ? "bricks" : worn;
  });
  for (const [x, z] of turns([5, 5])) {
    pillar(
      ctx,
      [x, 0, z],
      ["stone_brick_wall", "dark_oak_fence", "dark_oak_fence", LAMP],
    );
    const near = [
      [-Math.sign(x), 0],
      [0, -Math.sign(z)],
    ] as const;
    for (const [i, [dx, dz]] of near.entries()) {
      ctx.set(x + dx, -1, z + dz, "grass_block[snowy=false]");
      ctx.set(x + dx, 0, z + dz, ["pink_tulip", "azure_bluet"][i] ?? "poppy");
    }
  }
}

/** A striped awning over a counter of goods, at the side of the square. */
function stall(
  { ctx, palette }: Place,
  [x, z]: Column,
  [colour, goods]: readonly [string, readonly string[]],
): void {
  const inward = x < 0 ? 1 : -1;
  const front = x + 2 * inward;
  for (const dz of [0, 4]) {
    stack(ctx, [x, z + dz], [0, 4], palette.fence);
    stack(ctx, [front, z + dz], [0, 3], palette.fence);
  }
  for (let dz = 0; dz <= 4; dz += 1) {
    const wool = `${dz % 2 === 0 ? colour : "white"}_wool`;
    ctx.set(x, 4, z + dz, wool);
    if (dz % 4 !== 0) ctx.set(x, 3, z + dz, wool);
    ctx.set(x + inward, 3, z + dz, wool);
    ctx.set(front, 3, z + dz, wool);
  }
  const counter = ctx.mat.stairs(palette.stairs, {
    ascend: x < 0 ? "right" : "left",
    half: "top",
  });
  for (const [i, item] of goods.entries())
    pillar(ctx, [front, 0, z + 1 + i], [counter, item]);
  ctx.set(x, 0, z + 2, "hay_block[axis=y]");
}

const FRUIT = ["pumpkin", "potted_poppy", "melon"] as const;
const BAKING = ["cake", "candle[candles=3,lit=true]", "pumpkin"] as const;

const roofedWell: Square = (place) => {
  const { ctx, palette } = place;
  greenPaving(place);
  basin(
    place,
    (x, z) => Math.max(Math.abs(x), Math.abs(z)) <= 2,
    "stone_brick_wall",
  );
  const post = ctx.mat.axis(palette.beam, "y");
  for (const [x, z] of turns([2, 2]))
    pillar(ctx, [x, 0, z], [post, post, post, post]);
  for (const [x, z] of turns([2, 0]))
    ctx.set(x, 3, z, ctx.mat.axis(palette.beam, z === 0 ? "z" : "x"));
  for (const u of [-1, 1])
    for (const v of [-2, 2]) {
      ctx.set(u, 3, v, ctx.mat.axis(palette.beam, "x"));
      ctx.set(v, 3, u, ctx.mat.axis(palette.beam, "z"));
    }
  cover(
    place,
    cone([-2, -2, 2, 2], {
      eave: 4.5,
      rise: 4.5,
      over: 1,
      power: 1.1,
      thick: 2,
      square: true,
    }),
  );
  for (let x = -1; x <= 1; x += 1)
    ctx.set(x, 3, 0, ctx.mat.axis(palette.beam, "x"));
  ctx.set(0, 2, 0, BELL);
  stall(place, [-7, -2], ["red", FRUIT]);
  for (const [x, z, away] of turns([0, 5]).filter(([a]) => a === 0))
    bench(place, [x, z], away);
};

const marketCross: Square = (place) => {
  const { ctx, palette } = place;
  greenPaving(place);
  for (const [x, z, r] of disc(3.3)) {
    ctx.set(
      x,
      0,
      z,
      r > 2.4 ? "stone_brick_slab[type=bottom]" : "stone_bricks",
    );
    if (r <= 1.5)
      ctx.set(x, 1, z, r < 0.5 ? "bricks" : "brick_slab[type=bottom]");
  }
  const post = ctx.mat.axis(palette.post, "y");
  pillar(ctx, [0, 1, 0], [post, post, post, post, post, post, "bricks", LAMP]);
  for (const [i, [x, z]] of turns([0, 1]).entries()) {
    ctx.set(x, 5, z, ctx.mat.axis(palette.beam, x === 0 ? "z" : "x"));
    ctx.set(x, 4, z, i === 0 ? BELL : HUNG);
    ctx.set(
      x,
      6,
      z,
      ctx.mat.stairs("brick_stairs", {
        ascend: (["back", "right", "front", "left"] as const)[i] ?? "back",
      }),
    );
  }
  stall(place, [-7, -2], ["red", FRUIT]);
  stall(place, [7, -2], ["yellow", BAKING]);
};

export const temperateSquares = [roofedWell, marketCross] as const;
