import { kit, type Kit, type Part } from "./kit.ts";
import { shaftLining, shaftTurn } from "./stair.ts";

/** What the builders left in the alcove, one scene per variant. */
function scene(k: Kit, variant: number): void {
  const { mat, set } = k;
  const candles = (count: string) =>
    mat.block("white_candle", { candles: count, lit: "true" });
  if (variant === 0) {
    // A shrine for those who did not come back up.
    set(0, 4, -6, mat.block("chiseled_tuff_bricks"));
    set(0, 5, -6, mat.block("skeleton_skull", { rotation: "0" }));
    set(-1, 4, -6, candles("3"));
    set(1, 4, -6, candles("2"));
  } else if (variant === 1) {
    // A mason's rest: bench, stores and his bench tool.
    set(-1, 4, -6, k.stair("dark_oak_stairs", "back", "bottom"));
    set(0, 4, -6, k.stair("dark_oak_stairs", "back", "bottom"));
    set(1, 4, -6, mat.block("stonecutter", { facing: "south" }));
    set(1, 4, -5, mat.block("barrel", { facing: "up" }));
  } else {
    // A water butt and a place to put down a load.
    set(-1, 4, -6, mat.block("water_cauldron", { level: "3" }));
    set(1, 4, -6, mat.block("barrel", { facing: "up" }));
    set(1, 5, -6, mat.block("barrel", { facing: "south" }));
    set(0, 4, -6, mat.block("decorated_pot", { facing: "south" }));
  }
}

/** Landing off the seventh tread: three wide, a place to rest and pass. */
function alcove(k: Kit, variant: number): void {
  const { m, set } = k;
  k.each([-2, 2, 2, 7, -7, -3], (x, y, z) => {
    const shell = Math.abs(x) === 2 || z === -7 || y === 7 || y <= 3;
    const arch = z === -3 || z === -5;
    set(x, y, z, shell ? (arch ? m.frame : m.deep) : k.air);
  });
  k.box([-1, 1, 3, 3, -6, -3], m.floor);
  k.pendant(0, 6, -5, 0);
  scene(k, variant);
}

/** What shows behind the bars: a pocket the shaft was driven past. */
function pocketStone(k: Kit, variant: number): void {
  const { mat, set } = k;
  const stones = [
    ["amethyst_block", "calcite"],
    ["bone_block", "tuff"],
    ["moss_block", "mossy_cobblestone"],
  ][variant] ?? ["tuff", "deepslate"];
  const [rich = "tuff", poor = "deepslate"] = stones;
  k.each([3, 7, 0, 6, -3, 3], (x, y, z) => {
    const d = Math.hypot((x - 4) / 1.1, y - 3, z);
    if (x === 3 || d > 3.6) return;
    const wear = k.ctx.noise(x * 3 + y, z * 3, { scale: 3, salt: 16 });
    if (d > 2.2) set(x, y, z, mat.block(wear > 0.5 ? rich : poor));
    else set(x, y, z, k.air);
  });
}

/** A barred window on the right, at eye height where the stair passes it. */
function pocket(k: Kit, variant: number): void {
  const { m } = k;
  pocketStone(k, variant);
  k.box([3, 3, 1, 5, -2, 2], m.frame);
  k.box([3, 3, 2, 4, -1, 1], m.bars);
  k.box([4, 4, 2, 4, -1, 1], k.air);
  k.box([5, 5, 1, 1, 0, 0], m.dark);
  k.set(5, 2, 0, m.lamp);
}

/** One turn with its alcove and window; `variant` 0 to 2 picks the scenes. */
export function shaftPart(variant: number): Part {
  return (ctx, dy = 0) => {
    const k = kit(ctx, dy);
    shaftLining(k, 0);
    alcove(k, variant);
    pocket(k, variant);
    shaftTurn(k, 0);
  };
}
