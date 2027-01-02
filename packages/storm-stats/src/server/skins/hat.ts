import { decodeRgbaPng, encodeRgbaPng } from "./png.ts";

const LEGACY_HEIGHT = 32;
const WIDTH = 64;
/** An old skin's right half, which Minecraft inspects, starts here. */
const RIGHT_HALF = 32;
/** The hat layer is the top half of it. */
const HAT_HEIGHT = 16;

/**
 * The skin as Minecraft draws it. An old 64x32 skin had no see-through layer to
 * begin with, so when nothing in its right half is transparent the game ignores
 * the hat layer there; otherwise a filled-in background would cover the face.
 * Every other skin comes back byte for byte.
 */
export async function drawnSkin(
  png: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  if (view.getUint32(20) !== LEGACY_HEIGHT) {
    return new Uint8Array(png);
  }
  // Palette, greyscale, 16-bit and interlaced skins all come out as 8-bit RGBA.
  const { width, height, pixels } = decodeRgbaPng(
    await new Bun.Image(png).png().bytes(),
  );
  for (let y = 0; y < LEGACY_HEIGHT; y += 1) {
    for (let x = RIGHT_HALF; x < WIDTH; x += 1) {
      if ((pixels[(y * WIDTH + x) * 4 + 3] ?? 0) < 128) {
        return new Uint8Array(png);
      }
    }
  }
  for (let y = 0; y < HAT_HEIGHT; y += 1) {
    pixels.fill(0, (y * WIDTH + RIGHT_HALF) * 4, (y * WIDTH + WIDTH) * 4);
  }
  return encodeRgbaPng(width, height, pixels);
}
