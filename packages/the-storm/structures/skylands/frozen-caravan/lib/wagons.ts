/** Three hooped wagons in a ring; one has gone over, one is under the ice. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  lantern,
  porthole,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import {
  CLOTH,
  DARK,
  deadFire,
  drift,
  POST,
  spike,
  tent,
  WOOD,
} from "./ice.ts";

type Put = (u: number, v: number, w: number, block: string) => void;

/** The cloth over the hoops. A bare hoop is a hoop all the same. */
function hood(put: Put, w: number, bare: boolean): void {
  if (bare && w % 2 !== 0) return;
  const skin = bare ? DARK : CLOTH.full;
  for (const u of [-2, 2]) for (const v of [3, 4]) put(u, v, w, skin);
  const half = bare ? 2 : 1;
  for (let u = -half; u <= half; u += 1) put(u, 5, w, skin);
}

/** A wagon in its own coordinates: u across, v up, w along. `open` rows lost their cloth. */
function wagon(put: Put, open: (w: number) => boolean, empty: string): void {
  for (const [u, , w] of cellsIn([-1, 0, -3, 1, 0, 3])) put(u, 1, w, WOOD);
  for (const [u, v, w] of cellsIn([-1, 2, -3, 1, 4, 3])) put(u, v, w, empty);
  for (let w = -3; w <= 3; w += 1) {
    for (const u of [-2, 2]) put(u, 2, w, WOOD);
    hood(put, w, open(w));
  }
  for (const u of [-1, 0, 1]) put(u, 2, -3, WOOD);
  for (const w of [-3, -2, 1, 2])
    for (const [u, v] of cellsIn([-2, 0, 0, 2, 1, 0]))
      if (Math.abs(u) === 2) put(u, v, w, DARK);
  for (const w of [-2, 2]) for (const u of [-1, 0, 1]) put(u, 0, w, POST);
}

const along = (block: string, axis: "x" | "y" | "z"): string =>
  block.endsWith("log") ? `${block}[axis=${axis}]` : block;

export function wagonRing(ctx: BuildContext): void {
  const { mat } = ctx;
  // Left: whole, its back to the wind, door to the fire (+x seen from inside).
  wagon(
    (u, v, w, block) => {
      ctx.set(-6 + u, v, 1 + w, along(block, v === 0 ? "x" : "y"));
    },
    (w) => w > 1,
    ctx.AIR,
  );
  // Back: across, half its cloth gone.
  wagon(
    (u, v, w, block) => {
      ctx.set(2 + w, v, -7 + u, along(block, v === 0 ? "z" : "y"));
    },
    (w) => w > -2,
    ctx.AIR,
  );
  // Right: over on its side, hoops towards the fire, its load spilled.
  wagon(
    (u, v, w, block) => {
      ctx.set(9 - v, u + 2, 2 + w, along(block, "x"));
    },
    (w) => w > 0,
    ctx.AIR,
  );
  porthole(ctx, [-6, 3, -2], "back");
  for (const [x, z] of [
    [-6, 5],
    [-6, 6],
  ] as const)
    ctx.set(x, 0, z, mat.axis(POST, "z"));
  ctx.set(-6, 1, 5, mat.stairs("spruce_stairs", { ascend: "back" }));
  // What they carried.
  ctx.set(-7, 2, -1, "chest[facing=south,type=single]");
  ctx.set(-5, 2, -1, "barrel[facing=up]");
  lantern(ctx, [-7, 2, 1], false);
  ctx.set(0, 2, -7, "barrel[facing=up]");
  ctx.set(0, 2, -6, "hay_block");
  for (const [x, z, block] of [
    [3, 5, "barrel[facing=south]"],
    [4, 6, "decorated_pot"],
    [3, 0, "hay_block[axis=x]"],
  ] as const)
    ctx.set(x, 0, z, block);
  deadFire(ctx, [0, 0, 1]);
  tent(ctx, [-1, 0, 6], 3);
  // The ice came from behind, over the wagon at the back.
  spike(ctx, [6, 0, -7], [3, 8, -6], 2.6);
  spike(ctx, [-2, 0, -9], [-1, 6, -7], 1.9);
  spike(ctx, [9, 0, -3], [8, 5, -2], 1.3);
  drift(ctx, [-9, -2], [1, 5], 2.2);
  drift(ctx, [2, -9], [6, 1], 2.4);
  drift(ctx, [9, 6], [1, 3], 1.6);
  ctx.set(6, 0, 7, "dark_oak_trapdoor[half=bottom,open=false]");
}
