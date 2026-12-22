import sharp from "sharp";

export type ImageDiffResult = {
  readonly width: number;
  readonly height: number;
  readonly totalPixels: number;
  readonly changedPixels: number;
  readonly diffPercent: number;
  readonly diffPng: Buffer;
};

/**
 * Computes a pixel-level visual diff between two PNG/JPEG images and returns
 * a highlighted PNG image plus changed-pixel percentage.
 */
export async function diffImages(
  beforeBytes: Buffer,
  afterBytes: Buffer,
  threshold = 18,
): Promise<ImageDiffResult> {
  const beforeMeta = await sharp(beforeBytes).metadata();
  const afterMeta = await sharp(afterBytes).metadata();
  const width = Math.max(beforeMeta.width, afterMeta.width, 1);
  const height = Math.max(beforeMeta.height, afterMeta.height, 1);

  const [beforeRaw, afterRaw] = await Promise.all([
    sharp(beforeBytes)
      .resize(width, height, {
        fit: "contain",
        position: "left top",
        background: { r: 255, g: 255, b: 255, alpha: 1 },
      })
      .ensureAlpha()
      .raw()
      .toBuffer(),
    sharp(afterBytes)
      .resize(width, height, {
        fit: "contain",
        position: "left top",
        background: { r: 255, g: 255, b: 255, alpha: 1 },
      })
      .ensureAlpha()
      .raw()
      .toBuffer(),
  ]);

  const totalPixels = width * height;
  const out = Buffer.alloc(totalPixels * 4);
  let changedPixels = 0;

  for (let i = 0; i < totalPixels; i += 1) {
    const off = i * 4;
    const dr = Math.abs((beforeRaw[off] ?? 0) - (afterRaw[off] ?? 0));
    const dg = Math.abs((beforeRaw[off + 1] ?? 0) - (afterRaw[off + 1] ?? 0));
    const db = Math.abs((beforeRaw[off + 2] ?? 0) - (afterRaw[off + 2] ?? 0));
    if (dr > threshold || dg > threshold || db > threshold) {
      changedPixels += 1;
      out[off] = 235;
      out[off + 1] = 48;
      out[off + 2] = 92;
    } else {
      out[off] = Math.round((afterRaw[off] ?? 0) * 0.35);
      out[off + 1] = Math.round((afterRaw[off + 1] ?? 0) * 0.35);
      out[off + 2] = Math.round((afterRaw[off + 2] ?? 0) * 0.35);
    }
    out[off + 3] = 255;
  }

  const diffPng = await sharp(out, {
    raw: { width, height, channels: 4 },
  })
    .png()
    .toBuffer();

  return {
    width,
    height,
    totalPixels,
    changedPixels,
    diffPercent: Number(((changedPixels / totalPixels) * 100).toFixed(3)),
    diffPng,
  };
}
