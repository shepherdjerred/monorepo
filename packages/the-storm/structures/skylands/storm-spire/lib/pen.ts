/**
 * Shared vocabulary of the Storm Spire: an offset pen, the materials and the
 * round drum that every storey is built from.
 */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";

export type Part = (ctx: BuildContext, dy?: number) => void;
/** Right is +x, left is -x. */
export type Side = 1 | -1;
type Span = readonly [low: number, high: number];

export const COPPER = "waxed_cut_copper";
export const GRATE = "waxed_copper_grate";
export const GLASS = "purple_stained_glass";
export const SPARK = "pearlescent_froglight";

/** Outer radius of the drum, and the radius of the room inside it. */
export const DRUM = 10.6;
export const ROOM = 9.4;

export class Pen {
  readonly mat: BuildContext["mat"];
  readonly air: string;
  readonly ceramic: Material;
  readonly dark: Material;

  constructor(
    readonly ctx: BuildContext,
    readonly dy = 0,
  ) {
    this.mat = ctx.mat;
    this.air = ctx.AIR;
    this.ceramic = glaze(ctx);
    this.dark = ctx.mat.noise(
      [
        ["smooth_basalt", 6],
        ["blackstone", 2],
        ["polished_blackstone", 2],
      ],
      { scale: 3 },
    );
  }

  /** The same pen, working from another height. */
  up(by: number): Pen {
    return new Pen(this.ctx, this.dy + by);
  }

  put(x: number, y: number, z: number, material: Material): void {
    this.ctx.set(
      x,
      y + this.dy,
      z,
      typeof material === "string" ? this.mat.block(material) : material,
    );
  }

  /** An unseen light on the first ledge below, so that nothing spawns there. */
  glow(x: number, y: number, z: number): void {
    const { ctx } = this;
    const open = (v: number) => ctx.get(x, v + this.dy, z) === ctx.KEEP;
    if (!open(y)) return;
    for (let v = y; v > y - 12; v -= 1)
      if (!open(v - 1)) {
        this.put(x, v, z, "light[level=15]");
        return;
      }
  }

  /** A ring of twelve such lights. */
  halo(y: number, reach: number): void {
    for (let i = 0; i < 12; i += 1) {
      const turn = ((i * 30 + 15) * Math.PI) / 180;
      const x = Math.round(Math.sin(turn) * reach);
      const z = Math.round(Math.cos(turn) * reach);
      // At the back the next storey's tube starts, and needs the cell.
      const tube = z < -11 && Math.abs(x) < 4;
      this.glow(tube ? Math.sign(x) * 6 : x, y, z);
    }
  }

  fill(xs: Span, ys: Span, zs: Span, material: Material): void {
    for (let y = ys[0]; y <= ys[1]; y += 1)
      for (let x = xs[0]; x <= xs[1]; x += 1)
        for (let z = zs[0]; z <= zs[1]; z += 1) this.put(x, y, z, material);
  }

  /** Names a cell for the events of the spire. */
  spot(name: string, x: number, y: number, z: number): void {
    this.ctx.spot(name, x, y + this.dy, z);
  }

  /** Whether a player can stand with their feet here. */
  stands(x: number, y: number, z: number): boolean {
    const at = (v: number) => this.ctx.get(x, v + this.dy, z);
    return (
      at(y) === this.air &&
      at(y + 1) === this.air &&
      at(y - 1) !== this.air &&
      at(y - 1) !== this.ctx.KEEP
    );
  }

  /** Visits every column within `reach`, with its distance from the axis. */
  columns(reach: number, visit: (x: number, z: number, r: number) => void) {
    const far = Math.ceil(reach);
    for (let x = -far; x <= far; x += 1)
      for (let z = -far; z <= far; z += 1) {
        const r = Math.hypot(x, z);
        if (r <= reach) visit(x, z, r);
      }
  }

  /** A flat ring: every cell with inner < r <= outer. */
  ring(y: number, [inner, outer]: Span, material: Material): void {
    this.columns(outer, (x, z, r) => {
      if (r > inner) this.put(x, y, z, material);
    });
  }

  /** A solid of revolution round (cx, cz); null leaves the cell alone. */
  turned(
    [cx, cz]: readonly [number, number],
    ys: Span,
    cell: (r: number, y: number) => Material | null,
  ): void {
    for (let y = ys[0]; y <= ys[1]; y += 1)
      this.columns(6, (x, z, r) => {
        const material = cell(r, y);
        if (material !== null) this.put(cx + x, y, cz + z, material);
      });
  }
}

/** Pale glazed ceramic, scorched in streaks that run the whole height. */
function glaze(ctx: BuildContext): Material {
  const clean = ctx.mat.noise(
    [
      ["smooth_quartz", 5],
      ["quartz_bricks", 5],
      ["calcite", 1],
    ],
    { scale: 5 },
  );
  return (x, y, z) => {
    // Streaks depend on the column only, so they continue from part to part.
    const streak = ctx.noise(x * 2, z * 2, { scale: 5, octaves: 2, salt: 3 });
    const fray = ctx.noise(x * 5 + y, z * 5 - y, { scale: 4, salt: 8 });
    const burn = streak + fray * 0.18;
    if (burn > 0.86) return "minecraft:smooth_basalt";
    if (burn > 0.79) return "minecraft:andesite";
    return typeof clean === "string" ? clean : clean(x, y, z);
  };
}

/** Degrees from the back (-z), growing toward `side`; the front is 180. */
export function bearing(x: number, z: number, side: Side): number {
  return (Math.atan2(x * side, -z) * 180) / Math.PI;
}

/** Chooses a floor or ceiling block from the column and its radius. */
export type Pattern = (x: number, z: number, r: number) => Material;

/** One storey of the drum: floor at -1, ceiling at `height`, walls between. */
export function drum(
  p: Pen,
  height: number,
  patterns: { floor: Pattern; ceiling: Pattern },
): void {
  p.columns(DRUM, (x, z, r) => {
    const wall = r > ROOM;
    p.put(x, -1, z, wall ? p.ceramic : patterns.floor(x, z, r));
    p.put(x, height, z, wall ? p.ceramic : patterns.ceiling(x, z, r));
    p.fill([x, x], [0, height - 1], [z, z], wall ? p.ceramic : p.air);
  });
}

/** Dresses some courses of the wall: what each room has round its foot. */
export function dado(p: Pen, ys: Span, material: Material): void {
  for (let y = ys[0]; y <= ys[1]; y += 1) p.ring(y, [ROOM, DRUM], material);
}

/** An insulator skirt: three thin ceramic rings that shed the rain. */
export function skirt(p: Pen, y: number, reach: number): void {
  for (let i = 0; i < 3; i += 1)
    p.ring(y + i, [DRUM, reach - i * 1.9], p.ceramic);
  p.ring(y, [reach - 1, reach], "smooth_quartz");
}
