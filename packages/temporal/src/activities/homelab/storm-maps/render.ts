import type { Canvas } from "./livemap.ts";

export type Rendered = {
  readonly width: number;
  readonly height: number;
  readonly webp: Uint8Array;
};
export type Colour = readonly [red: number, green: number, blue: number];

const BMP_HEADER_BYTES = 54;

/** The share of the picture that the LiveMap has drawn. */
export function coverageOf(canvas: Canvas): number {
  let drawn = 0;
  for (let i = 3; i < canvas.rgba.length; i += 4)
    if ((canvas.rgba[i] ?? 0) > 0) drawn++;
  return drawn / (canvas.width * canvas.height);
}

/**
 * How much light a pixel gets from the north-west: slopes facing it are
 * brighter and slopes facing away darker, which makes terrain readable from
 * straight above. A pixel beside undrawn ground is left as it is.
 */
function lightAt(canvas: Canvas, index: number, strength: number): number {
  const neighbour = index - canvas.width - 1;
  if (index % canvas.width === 0 || neighbour < 0) return 1;
  if (canvas.rgba[neighbour * 4 + 3] === 0) return 1;
  const slope = (canvas.heights[index] ?? 0) - (canvas.heights[neighbour] ?? 0);
  return Math.min(1.27, Math.max(0.7, 1 + slope * strength));
}

/**
 * Shades the canvas over `background` into a 24-bit BMP, the one uncompressed
 * format `Bun.Image` reads everywhere. That spares the worker a native module.
 */
export function shadeToBmp(
  canvas: Canvas,
  blocksPerPixel: number,
  background: Colour,
): Uint8Array {
  const { width, height, rgba } = canvas;
  const stride = Math.ceil((width * 3) / 4) * 4;
  const bmp = Buffer.alloc(BMP_HEADER_BYTES + stride * height);
  bmp.write("BM");
  bmp.writeUInt32LE(bmp.length, 2);
  bmp.writeUInt32LE(BMP_HEADER_BYTES, 10);
  bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(width, 18);
  bmp.writeInt32LE(-height, 22); // Negative: the first row is the top one.
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(24, 28);
  // A coarser pixel spans more ground, so the same step is a gentler slope.
  const strength = 0.06 / Math.max(1, blocksPerPixel / 2.5);
  for (let index = 0; index < width * height; index++) {
    const from = index * 4;
    const alpha = (rgba[from + 3] ?? 0) / 255;
    const light = alpha === 0 ? 1 : lightAt(canvas, index, strength);
    const to =
      BMP_HEADER_BYTES +
      Math.floor(index / width) * stride +
      (index % width) * 3;
    for (let channel = 0; channel < 3; channel++) {
      const lit = Math.min(255, (rgba[from + channel] ?? 0) * light);
      const under = background[channel] ?? 0;
      // BMP stores blue first.
      bmp[to + 2 - channel] = Math.round(lit * alpha + under * (1 - alpha));
    }
  }
  return bmp;
}

/** Encodes the shaded canvas, scaled down to `maxWidth` when it is wider. */
export async function render(
  canvas: Canvas,
  options: {
    readonly blocksPerPixel: number;
    readonly background: Colour;
    readonly maxWidth: number;
    readonly lossless: boolean;
  },
): Promise<Rendered> {
  const width = Math.min(canvas.width, options.maxWidth);
  const height = Math.max(
    1,
    Math.round((canvas.height * width) / canvas.width),
  );
  const image = new Bun.Image(
    shadeToBmp(canvas, options.blocksPerPixel, options.background),
  );
  if (width !== canvas.width) image.resize(width, height);
  const webp = await image
    .webp(options.lossless ? { lossless: true } : { quality: 82 })
    .bytes();
  return { width, height, webp };
}
