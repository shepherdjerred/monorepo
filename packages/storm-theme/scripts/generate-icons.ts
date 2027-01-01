import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { z } from "zod";
import art from "./icon-art.json";

// Draws The Storm's own 16x16 icons from the text grids in icon-art.json. Each
// character is a palette color and "." is empty. A grid is at most 14x14, which
// leaves room for the outline added around it.
const SIZE = 16;
const MAX_GRID = 14;

const { palette, icons } = z
  .strictObject({
    palette: z.record(z.string().length(1), z.string().regex(/^#[\da-f]{6}$/)),
    icons: z.record(z.string(), z.array(z.string()).min(1).max(MAX_GRID)),
  })
  .parse(art);

type Rgb = readonly number[];

function color(key: string): Rgb {
  const hex = palette[key];
  if (hex === undefined) throw new Error(`Unknown palette key "${key}"`);
  return [1, 3, 5].map((start) =>
    Number.parseInt(hex.slice(start, start + 2), 16),
  );
}

/** Below 1 darkens toward black; above 1 lightens toward white. */
function shade(rgb: Rgb, factor: number): Rgb {
  return rgb.map((value) => {
    const next =
      factor > 1 ? value + (255 - value) * (factor - 1) : value * factor;
    return Math.max(0, Math.min(255, next));
  });
}

function draw(name: string, rows: readonly string[]): Uint8Array {
  const width = Math.max(...rows.map((row) => row.length));
  if (width > MAX_GRID) throw new Error(`Icon ${name} is wider than 14`);
  const left = 1 + ((MAX_GRID - width) >> 1);
  const top = 1 + ((MAX_GRID - rows.length) >> 1);
  const cell = (x: number, y: number): string | undefined => {
    const key = rows[y - top]?.[x - left];
    return key === "." ? undefined : key;
  };
  const filled = (x: number, y: number): boolean => cell(x, y) !== undefined;

  const outline = (x: number, y: number): Rgb | undefined => {
    // A darkened copy of the first filled neighbor.
    const neighbor =
      cell(x, y - 1) ?? cell(x - 1, y) ?? cell(x + 1, y) ?? cell(x, y + 1);
    return neighbor === undefined ? undefined : shade(color(neighbor), 0.3);
  };
  // Light from the top left; "*" is a flat highlight.
  const fill = (key: string, x: number, y: number): Rgb => {
    if (key === "*") return color(key);
    const lit = !filled(x, y - 1) || !filled(x - 1, y);
    const shadowed = !filled(x, y + 1) || !filled(x + 1, y);
    let factor = (x * 7 + y * 13) % 5 === 0 ? 0.93 : 1;
    if (lit && !shadowed) factor = 1.32;
    else if (shadowed && !lit) factor = 0.72;
    return shade(color(key), factor);
  };

  const pixels = new Uint8Array(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const key = cell(x, y);
      const rgb = key === undefined ? outline(x, y) : fill(key, x, y);
      if (rgb !== undefined) pixels.set([...rgb, 255], (y * SIZE + x) * 4);
    }
  }
  return pixels;
}

const root = new URL("../assets/icons/", import.meta.url);
const check = Bun.argv.includes("--check");

const expected = new Set(Object.keys(icons).map((name) => `${name}.png`));
if (check) {
  for await (const file of new Bun.Glob("*.png").scan(fileURLToPath(root))) {
    if (!expected.has(file)) {
      throw new Error(`assets/icons/${file} has no drawing in icon-art.json`);
    }
  }
}

for (const [name, rows] of Object.entries(icons)) {
  const pixels = draw(name, rows);
  const destination = Bun.file(new URL(`${name}.png`, root));
  if (check) {
    // Compare pixels, so a PNG encoder upgrade is not reported as drift.
    const actual = await sharp(await destination.bytes())
      .ensureAlpha()
      .raw()
      .toBuffer();
    if (!actual.equals(Buffer.from(pixels))) {
      throw new Error(`Run storm-theme generate: icons/${name}.png differs`);
    }
  } else {
    const png = await sharp(pixels, {
      raw: { width: SIZE, height: SIZE, channels: 4 },
    })
      .png({ compressionLevel: 9 })
      .toBuffer();
    await Bun.write(destination, png);
  }
}
