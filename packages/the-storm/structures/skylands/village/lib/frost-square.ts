/** The frost squares: standing stones around a fire, or around ice. */
import {
  bench,
  bellFrame,
  disc,
  LAMP,
  pave,
  pillar,
  type Place,
  turns,
} from "./ground.ts";
import type { Square } from "./squares.ts";

function stonePaving(place: Place): void {
  const { ctx, palette } = place;
  const slabs = ctx.mat.noise(
    [
      ["cobbled_deepslate", 4],
      ["polished_deepslate", 2],
      ["andesite", 2],
      ["packed_ice", 1],
    ],
    { scale: 2 },
  );
  pave(place, (_x, _z, r) => (r < 4.4 && r > 3.4 ? "spruce_planks" : slabs));
  const tall = [4, 3, 5, 3];
  const stone = ["polished_deepslate", "cobbled_deepslate"];
  for (const [i, [x, z]] of turns([5, 4]).entries()) {
    const height = tall[i] ?? 3;
    for (let y = 0; y < height; y += 1)
      ctx.set(x, y, z, stone[(y + i) % 2] ?? "stone");
    ctx.set(x, height, z, "snow[layers=2]");
    const inward = x < 0 ? 1 : -1;
    ctx.set(x + inward, 0, z, "polished_deepslate_wall");
    ctx.set(x + inward, 1, z, LAMP);
  }
  const log = ctx.mat.axis(palette.post, "y");
  bellFrame(place, [0, -6], [log, log, log, log]);
  for (const side of [-3, 3]) {
    ctx.set(side, 4, -6, ctx.mat.axis(palette.beam, "x"));
    ctx.set(side, 5, -6, "bone_block[axis=y]");
  }
  for (const [x, z, away] of turns([0, 4]))
    if (away !== "back") bench(place, [x, z], away);
}

const greatFire: Square = (place) => {
  const { ctx } = place;
  stonePaving(place);
  for (const [x, z, r] of disc(2.5)) {
    const rim = r > 1.5;
    ctx.set(x, 0, z, rim ? "polished_deepslate_wall" : "campfire[lit=true]");
    ctx.set(x, -1, z, rim ? "polished_deepslate" : "hay_block[axis=y]");
  }
  // Logs stacked on end over the flames.
  pillar(
    ctx,
    [0, 0, 0],
    ["spruce_log[axis=y]", "spruce_log[axis=y]", "campfire[lit=true]"],
  );
  for (const [x, z] of turns([0, 1]))
    ctx.set(x, 1, z, `stripped_spruce_log[axis=${x === 0 ? "z" : "x"}]`);
};

const iceSpire: Square = (place) => {
  const { ctx } = place;
  stonePaving(place);
  for (const [x, z, r] of disc(2.6)) {
    const rim = r > 2.1;
    ctx.set(x, -1, z, rim ? "polished_deepslate" : "blue_ice");
    if (rim) {
      ctx.set(x, 0, z, "polished_deepslate_wall");
      continue;
    }
    const tall =
      8.5 - r * 3.3 + ctx.noise(x * 3, z * 3, { scale: 2, salt: 9 }) * 2;
    for (let y = 0; y < tall; y += 1)
      ctx.set(x, y, z, y > tall - 2.5 ? "packed_ice" : "blue_ice");
  }
  for (const [x, z] of turns([1, 1])) ctx.set(x, 1, z, "sea_lantern");
};

export const frostSquares = [greatFire, iceSpire] as const;
