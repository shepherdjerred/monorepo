import sharp from "sharp";
import { describe, expect, test } from "vitest";
import { encodeShowcaseWebp, safeFileName } from "./generate-types.ts";

describe("encodeShowcaseWebp", () => {
  test("transcodes PNG bytes into a valid WebP image", async () => {
    const pngBytes = await sharp({
      create: {
        width: 32,
        height: 16,
        channels: 4,
        background: { r: 20, g: 40, b: 80, alpha: 1 },
      },
    })
      .png()
      .toBuffer();

    const webpBytes = await encodeShowcaseWebp(pngBytes);
    const metadata = await sharp(webpBytes).metadata();

    expect(metadata.format).toBe("webp");
    expect(metadata.width).toBe(32);
    expect(metadata.height).toBe(16);
  });

  test("safeFileName formats webp filenames", () => {
    expect(safeFileName("draft-prematch", "webp")).toBe("draft-prematch.webp");
  });
});
