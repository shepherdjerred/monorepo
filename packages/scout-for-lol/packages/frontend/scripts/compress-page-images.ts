import { createHash } from "node:crypto";
import type { AstroIntegration } from "astro";
import type { IntegrationOptions, PageDetails } from "astro-opengraph-images";
import sharp from "sharp";
import { releaseCards } from "./release-cards.ts";

const mib = (bytes: number) => (bytes / 1024 ** 2).toFixed(0);

function pixels(png: Uint8Array): Promise<Buffer> {
  return sharp(png).ensureAlpha().raw().toBuffer();
}

function fingerprint(rgba: Buffer) {
  return createHash("sha256").update(rgba).digest();
}

// Keep the original PNG as the encoder input. Decoding it first loses density
// metadata, even when the decoded pixels happen to match.
async function compress(original: Uint8Array) {
  const smaller = await sharp(original)
    .png({ palette: true, quality: 100, dither: 0, compressionLevel: 9 })
    .toBuffer();
  const [before, after] = await Promise.all([
    pixels(original),
    pixels(smaller),
  ]);
  const exact = smaller.length < original.length && before.equals(after);
  return {
    png: exact ? smaller : original,
    size: original.length,
    before,
  };
}

const BYTE_LENGTH = 4;
const HEADER = BYTE_LENGTH + 32;

async function encode(draw: () => Promise<Uint8Array>) {
  const { png, size, before } = await compress(await draw());
  const length = Buffer.alloc(BYTE_LENGTH);
  length.writeUInt32BE(size);
  return Buffer.concat([length, fingerprint(before), png]);
}

// The release pair has a private store keyed by the complete rendering input.
// Save the size and original pixel digest with the final PNG. The store seals
// the whole record and the second build independently decodes the image.
async function restore(bytes: Buffer, reused: boolean) {
  if (bytes.length <= HEADER)
    throw new Error("Invalid Scout release card header");
  const size = bytes.readUInt32BE();
  const png = bytes.subarray(HEADER);
  if (png.length > size) throw new Error("Invalid Scout release card size");
  if (reused) {
    const verified = fingerprint(await pixels(png));
    if (!verified.equals(bytes.subarray(BYTE_LENGTH, HEADER)))
      throw new Error("Scout release card pixels changed");
  }
  return { png, size };
}

/** The Open Graph integration already limits rendering to eight pages. */
export function pageImages(
  directory: string | undefined,
  flavor: string | undefined,
) {
  const { getOrDraw } = releaseCards(directory, flavor);
  const totals = { images: 0, rewritten: 0, before: 0, after: 0, reused: 0 };

  function count({ png, size }: { png: Uint8Array; size: number }) {
    totals.images += 1;
    totals.rewritten += png.length < size ? 1 : 0;
    totals.before += size;
    totals.after += png.length;
    return png;
  }

  async function renderPng(
    details: PageDetails,
    draw: () => Promise<Uint8Array>,
    options: IntegrationOptions,
  ) {
    if (!getOrDraw) return count(await compress(await draw()));
    const { record, reused } = await getOrDraw(
      details,
      () => encode(draw),
      options,
    );
    if (reused) totals.reused += 1;
    return count(await restore(record, reused));
  }

  const report: AstroIntegration = {
    name: "scout-page-images",
    hooks: {
      "astro:build:done": ({ pages, logger }) => {
        if (totals.images === 0 || totals.images !== pages.length)
          throw new Error("Expected one Scout image per rendered page");
        logger.info(
          `Page images: ${totals.rewritten.toString()} of ${totals.images.toString()} rewritten, ${mib(totals.before)} MiB to ${mib(totals.after)} MiB, ${totals.reused.toString()} reused`,
        );
      },
    },
  };

  return { renderPng, report };
}
