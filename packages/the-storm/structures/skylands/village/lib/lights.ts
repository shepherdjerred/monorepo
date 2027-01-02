/** Dim, unseen lights wherever a monster could otherwise stand in the dark. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Bounds } from "@shepherdjerred/mc-build/components/solids/index.ts";

const GLOWS: readonly (readonly [RegExp, number])[] = [
  [/lantern\[|campfire\[.*lit=true|bulb\[.*lit=true|froglight/u, 15],
  [/furnace\[.*lit=true/u, 13],
  [/light\[/u, 8],
];
const THIN =
  /keep$|air$|glass|chain|lantern|fence|ladder|stairs|slab|door|carpet|candle|bars|_wall|rod|potted|_bed\[|campfire|light\[|bell|water|wheat|carrots|potatoes|beetroots|_stem|vine|leaves|_shelf|_sign|banner/u;
const STEP_ON = /slab\[type=top|stairs\[.*half=top/u;
const STANDS = /keep$|air$|light\[|carpet|wheat|short_grass|fern|flower/u;
const DIM = 8;
const OUTSIDE = -1;

/** A box of block light, filled a level at a time. */
class LightMap {
  private readonly level: Uint8Array;
  private readonly thin: boolean[];
  private readonly w: number;
  private readonly d: number;

  constructor(
    private readonly ctx: BuildContext,
    private readonly box: Bounds,
  ) {
    const [x0, y0, z0, x1, y1, z1] = box;
    this.w = x1 - x0 + 1;
    this.d = z1 - z0 + 1;
    const size = this.w * this.d * (y1 - y0 + 1);
    this.level = new Uint8Array(size);
    this.thin = Array.from({ length: size }, (_, i) =>
      THIN.test(ctx.get(...this.cell(i))),
    );
    for (let i = 0; i < size; i += 1) {
      const state = ctx.get(...this.cell(i));
      const glow = GLOWS.find(([match]) => match.test(state));
      if (glow !== undefined) this.shine(i, glow[1]);
    }
  }

  private cell(i: number): [x: number, y: number, z: number] {
    const [x0, y0, z0] = this.box;
    const layer = this.w * this.d;
    return [
      x0 + (i % this.w),
      y0 + Math.floor(i / layer),
      z0 + Math.floor((i % layer) / this.w),
    ];
  }

  /** The six cells next to one, or `OUTSIDE` past an edge of the box. */
  private beside(i: number): number[] {
    const layer = this.w * this.d;
    const x = i % this.w;
    const row = i % layer;
    return [
      x > 0 ? i - 1 : OUTSIDE,
      x < this.w - 1 ? i + 1 : OUTSIDE,
      row >= this.w ? i - this.w : OUTSIDE,
      row < layer - this.w ? i + this.w : OUTSIDE,
      i >= layer ? i - layer : OUTSIDE,
      i < this.level.length - layer ? i + layer : OUTSIDE,
    ];
  }

  private shine(from: number, light: number): void {
    this.level[from] = light;
    const queue = [from];
    for (const i of queue) {
      const next = (this.level[i] ?? 0) - 1;
      for (const j of this.beside(i)) {
        if (j === OUTSIDE || this.thin[j] !== true) continue;
        if ((this.level[j] ?? 0) < next) {
          this.level[j] = next;
          queue.push(j);
        }
      }
    }
  }

  /** Adds a light on every dark surface. */
  fill(): void {
    const layer = this.w * this.d;
    for (let i = layer; i < this.level.length - layer; i += 1) {
      if ((this.level[i] ?? 0) > 0) continue;
      const [x, y, z] = this.cell(i);
      const floor = this.ctx.get(x, y - 1, z);
      const firm = STEP_ON.test(floor) || !THIN.test(floor);
      const here = this.ctx.get(x, y, z);
      const clear = STANDS.test(here) && STANDS.test(this.ctx.get(x, y + 1, z));
      if (!firm || !clear || !/keep$|air$/u.test(here)) continue;
      this.ctx.set(x, y, z, `light[level=${DIM.toString()}]`);
      this.shine(i, DIM);
    }
  }
}

export function safeLight(ctx: BuildContext, box: Bounds): void {
  new LightMap(ctx, box).fill();
}
