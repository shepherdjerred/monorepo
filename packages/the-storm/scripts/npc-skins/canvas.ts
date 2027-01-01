/**
 * A 64x64 player skin addressed by body part, layer and face instead of raw
 * texture coordinates. Every face is viewed from outside, so x runs left to
 * right as a viewer sees it and y runs down.
 */
import { SIZE } from "#bots/png.ts";

export type Rgb = readonly [number, number, number];
type Model = "wide" | "slim";
type Part = "head" | "body" | "armR" | "armL" | "legR" | "legL";
type Layer = "base" | "over";
type Face = "right" | "front" | "left" | "back" | "top" | "bottom";

/** One face of one layer of a body part. */
type Spot = readonly [Part, Layer, Face];

/** The pixel being painted. `ring` runs continuously right, front, left, back. */
export type At = {
  part: Part;
  face: Face;
  x: number;
  y: number;
  w: number;
  h: number;
  ring: number;
};
/** A colour for a pixel, or undefined to leave it alone. */
export type Paint = (at: At) => Rgb | undefined;

type Box = { u: number; v: number; w: number; h: number; d: number };

const ORIGINS: Record<Part, Record<Layer, readonly [number, number]>> = {
  head: { base: [0, 0], over: [32, 0] },
  body: { base: [16, 16], over: [16, 32] },
  armR: { base: [40, 16], over: [40, 32] },
  armL: { base: [32, 48], over: [48, 48] },
  legR: { base: [0, 16], over: [0, 32] },
  legL: { base: [16, 48], over: [0, 48] },
};

const SIDES = ["right", "front", "left", "back"] as const;
export const ARMS = ["armR", "armL"] as const;
export const LEGS = ["legR", "legL"] as const;

export class Skin {
  readonly pixels = new Uint8Array(SIZE * SIZE * 4);

  constructor(readonly model: Model) {}

  private box(part: Part, layer: Layer): Box {
    const [u, v] = ORIGINS[part][layer];
    if (part === "head") {
      return { u, v, w: 8, h: 8, d: 8 };
    }
    const arm = part === "armR" || part === "armL";
    const w = part === "body" ? 8 : arm && this.model === "slim" ? 3 : 4;
    return { u, v, w, h: 12, d: 4 };
  }

  /** The size of a face in pixels. */
  size(part: Part, face: Face): readonly [number, number] {
    const { w, h, d } = this.box(part, "base");
    if (face === "top" || face === "bottom") {
      return [w, d];
    }
    return [face === "front" || face === "back" ? w : d, h];
  }

  private origin(part: Part, layer: Layer, face: Face): [number, number] {
    const { u, v, w, d } = this.box(part, layer);
    const at: Record<Face, [number, number]> = {
      top: [u + d, v],
      bottom: [u + d + w, v],
      right: [u, v + d],
      front: [u + d, v + d],
      left: [u + d + w, v + d],
      back: [u + d + w + d, v + d],
    };
    return at[face];
  }

  /** Paints a rectangle of one face; parts outside the face are clipped. */
  rect(
    [part, layer, face]: Spot,
    [x0, y0, rw, rh]: readonly [number, number, number, number],
    paint: Paint | Rgb,
  ): this {
    const [w, h] = this.size(part, face);
    const [ou, ov] = this.origin(part, layer, face);
    const ringStart = {
      right: 0,
      front: 0,
      left: 0,
      back: 0,
      top: 0,
      bottom: 0,
    };
    const { w: bw, d } = this.box(part, "base");
    ringStart.front = d;
    ringStart.left = d + bw;
    ringStart.back = d + bw + d;
    for (let y = Math.max(0, y0); y < Math.min(h, y0 + rh); y++) {
      for (let x = Math.max(0, x0); x < Math.min(w, x0 + rw); x++) {
        const color =
          typeof paint === "function"
            ? paint({ part, face, x, y, w, h, ring: ringStart[face] + x })
            : paint;
        if (color !== undefined) {
          const at = ((ov + y) * SIZE + ou + x) * 4;
          this.pixels.set([...color, 255], at);
        }
      }
    }
    return this;
  }

  px(spot: Spot, [x, y]: readonly [number, number], c: Rgb): this {
    return this.rect(spot, [x, y, 1, 1], c);
  }

  /** Rows `from` up to but not including `to`, all the way round. */
  ring(
    [part, layer]: readonly [Part, Layer],
    [from, to]: readonly [number, number],
    paint: Paint | Rgb,
  ): this {
    for (const face of SIDES) {
      this.rect([part, layer, face], [0, from, 8, to - from], paint);
    }
    return this;
  }

  /** Every face of a part. */
  all(part: Part, layer: Layer, paint: Paint | Rgb): this {
    this.ring([part, layer], [0, 12], paint);
    this.rect([part, layer, "top"], [0, 0, 8, 8], paint);
    return this.rect([part, layer, "bottom"], [0, 0, 8, 8], paint);
  }

  /**
   * Pixel art: one string per row, one character per pixel, `.` for a pixel
   * left alone. Coordinates start at (x, y) on the face.
   */
  art(
    spot: Spot,
    [x, y]: readonly [number, number],
    rows: readonly string[],
    legend: Readonly<Record<string, Rgb>>,
  ): this {
    for (const [dy, row] of rows.entries()) {
      for (const [dx, key] of row.split("").entries()) {
        if (key === ".") {
          continue;
        }
        const color = legend[key];
        if (color === undefined) {
          throw new Error(`pixel art uses ${key} without a colour`);
        }
        this.px(spot, [x + dx, y + dy], color);
      }
    }
    return this;
  }

  /** Both legs as one 8-wide front or back face. */
  legs(
    layer: Layer,
    face: "front" | "back",
    [x0, y0, w, h]: readonly [number, number, number, number],
    paint: Paint | Rgb,
  ): this {
    const [first, second] =
      face === "front"
        ? (["legR", "legL"] as const)
        : (["legL", "legR"] as const);
    this.rect([first, layer, face], [x0, y0, Math.min(w, 4 - x0), h], paint);
    return this.rect(
      [second, layer, face],
      [Math.max(0, x0 - 4), y0, x0 + w - Math.max(4, x0), h],
      paint,
    );
  }

  /** Clears overlay pixels, to cut an opening in a garment. */
  clear(
    part: Part,
    face: Face,
    [x0, y0, w, h]: readonly [number, number, number, number],
  ): this {
    const [ou, ov] = this.origin(part, "over", face);
    const [fw, fh] = this.size(part, face);
    for (let y = y0; y < Math.min(fh, y0 + h); y++) {
      for (let x = x0; x < Math.min(fw, x0 + w); x++) {
        this.pixels.set([0, 0, 0, 0], ((ov + y) * SIZE + ou + x) * 4);
      }
    }
    return this;
  }
}
