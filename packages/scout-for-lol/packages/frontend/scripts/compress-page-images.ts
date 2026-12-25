/**
 * Shrink the Open Graph image `astro build` writes beside each page.
 *
 * Runs after `astro build`. There is one image per page and every site release
 * is archived, so their size is most of what a release stores. The images are a
 * few flat colours and text, which a 256-colour PNG holds exactly. An image it
 * would change by even one pixel keeps its original bytes.
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const CONCURRENCY = 8;
const outputRoot = fileURLToPath(new URL("../dist/", import.meta.url));

function pixels(png: Buffer): Promise<Buffer> {
  return sharp(png).ensureAlpha().raw().toBuffer();
}

const totals = { images: 0, rewritten: 0, before: 0, after: 0 };

async function compress(file: string): Promise<void> {
  const original = await readFile(file);
  const smaller = await sharp(original)
    .png({ palette: true, quality: 100, dither: 0, compressionLevel: 9 })
    .toBuffer();
  const [before, after] = await Promise.all([
    pixels(original),
    pixels(smaller),
  ]);
  const exact = smaller.length < original.length && before.equals(after);
  if (exact) await writeFile(file, smaller);
  totals.images += 1;
  totals.rewritten += exact ? 1 : 0;
  totals.before += original.length;
  totals.after += exact ? smaller.length : original.length;
}

// A page's image has the page's own name, so other PNGs are left alone.
const pages = [...new Bun.Glob("**/*.html").scanSync({ cwd: outputRoot })]
  .map((page) => path.join(outputRoot, page.replace(/\.html$/u, ".png")))
  .toSorted();
const queue = pages.values();
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    for (const file of queue) {
      if (await Bun.file(file).exists()) await compress(file);
    }
  }),
);
if (totals.images === 0) throw new Error("The build wrote no page images");

const mib = (bytes: number) => (bytes / 1024 ** 2).toFixed(0);
console.log(
  `Page images: ${totals.rewritten.toString()} of ${totals.images.toString()} rewritten, ${mib(totals.before)} MiB to ${mib(totals.after)} MiB`,
);
