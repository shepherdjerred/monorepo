import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { IntegrationOptions, PageDetails } from "astro-opengraph-images";
import sharp from "sharp";
import { pageImages } from "./compress-page-images.ts";
import { expect, test } from "vitest";
import { releaseCards } from "./release-cards.ts";

const page: PageDetails = {
  title: "Ahri",
  description: "Mid",
  type: "website",
  url: "/ahri/",
  image: "/ahri/index.png",
};
const options: IntegrationOptions = {
  width: 1200,
  height: 630,
  verbose: false,
  fonts: [{ name: "Spiegel", data: Buffer.from("font") }],
};

const fresh = () => Promise.resolve(Buffer.from("fresh"));

async function pair() {
  const directory = await mkdtemp(path.join(tmpdir(), "scout-cards-test-"));
  const prod = releaseCards(directory, "prod").getOrDraw;
  const beta = releaseCards(directory, "beta").getOrDraw;
  if (!prod || !beta) throw new Error("Missing release renderer");
  await prod(page, () => Promise.resolve(Buffer.from("first")), options);
  return {
    directory,
    beta,
    [Symbol.asyncDispose]: () =>
      rm(directory, { recursive: true, force: true }),
  };
}

test("a matching card reuses the production bytes without drawing again", async () => {
  await using cache = await pair();
  const result = await cache.beta(
    { ...page },
    () => Promise.reject(new Error("unexpected render")),
    { ...options },
  );
  expect(result).toEqual({ record: Buffer.from("first"), reused: true });
});

test("changed metadata, size and fonts draw fresh cards without writing to the production set", async () => {
  await using cache = await pair();
  for (const change of [
    { title: "Akali" },
    { description: "Top" },
    { type: "article" },
    { url: "/other/" },
    { image: "/beta.png" },
  ]) {
    expect(await cache.beta({ ...page, ...change }, fresh, options)).toEqual({
      record: Buffer.from("fresh"),
      reused: false,
    });
  }
  for (const variant of [
    { ...options, width: 600 },
    { ...options, height: 300 },
    { ...options, fonts: [{ name: "Spiegel", data: Buffer.from("changed") }] },
  ] satisfies IntegrationOptions[]) {
    expect(await cache.beta(page, fresh, variant)).toEqual({
      record: Buffer.from("fresh"),
      reused: false,
    });
  }
  expect(await readdir(cache.directory)).toHaveLength(1);
});

test("a damaged release entry is an error", async () => {
  await using cache = await pair();
  const [key] = await readdir(cache.directory);
  if (!key) throw new Error("Missing entry");
  await writeFile(path.join(cache.directory, key), Buffer.alloc(50));
  await expect(
    cache.beta(page, () => Promise.resolve(Buffer.from("unexpected")), options),
  ).rejects.toThrow("Corrupt Scout release card");
});

test("only explicit production and beta archive builds can share cards", () => {
  expect(releaseCards(undefined, "beta")).toEqual({});
  expect(() => releaseCards(tmpdir(), "preview")).toThrow("Invalid");
  expect(() => releaseCards("dist", "prod")).toThrow("Invalid");
});

async function solid() {
  return sharp({
    create: {
      width: 200,
      height: 140,
      channels: 4,
      background: "#112244",
    },
  })
    .png()
    .toBuffer();
}

test("the first build verifies the encoded bytes and beta only needs the sealed image", async () => {
  await using cache = await pair();
  const details = { ...page, title: "Other" };
  const prod = pageImages(cache.directory, "prod");
  const beta = pageImages(cache.directory, "beta");
  const original = await solid();
  const png = await prod.renderPng(details, solid, options);
  const expected = await sharp(original)
    .png({ palette: true, quality: 100, dither: 0, compressionLevel: 9 })
    .toBuffer();
  expect(png.length).toBeLessThan(original.length);
  expect(png).toEqual(expected);
  expect(
    await beta.renderPng(
      details,
      () => Promise.reject(new Error("unexpected draw")),
      options,
    ),
  ).toEqual(png);
  expect(
    await beta.renderPng({ ...details, url: "/new/" }, solid, options),
  ).toEqual(png);
  expect(await readdir(cache.directory)).toHaveLength(2);
  expect(
    await pageImages(undefined, undefined).renderPng(page, solid, options),
  ).toEqual(png);
});

test("even a smaller palette encoding cannot change one pixel", async () => {
  // More than 256 different opaque colors cannot fit an indexed PNG.
  const rgba = Buffer.alloc(256 * 16 * 4);
  for (let i = 0; i < 256 * 16; i++) {
    rgba.writeUInt32BE(i * 256 + 255, i * 4);
  }
  const original = await sharp(rgba, {
    raw: { width: 256, height: 16, channels: 4 },
  })
    .png({ compressionLevel: 0 })
    .toBuffer();
  const candidate = await sharp(original)
    .png({ palette: true, quality: 100, dither: 0, compressionLevel: 9 })
    .toBuffer();
  expect(candidate.length).toBeLessThan(original.length);
  const draw = () => Promise.resolve(original);
  const standalone = pageImages(undefined, undefined);
  expect(await standalone.renderPng(page, draw, options)).toEqual(original);
  await using cache = await pair();
  const details = { ...page, title: "Many colors" };
  expect(
    await pageImages(cache.directory, "prod").renderPng(details, draw, options),
  ).toEqual(original);
  expect(
    await pageImages(cache.directory, "beta").renderPng(
      details,
      fresh,
      options,
    ),
  ).toEqual(original);
});

test("beta validates the original pixel digest even with a valid outer checksum", async () => {
  await using cache = await pair();
  const produce = releaseCards(cache.directory, "prod").getOrDraw;
  if (!produce) throw new Error("Missing record writer");
  const details = { ...page, title: "Wrong proof" };
  const png = await solid();
  const header = Buffer.alloc(36);
  header.writeUInt32BE(png.length);
  await produce(
    details,
    () => Promise.resolve(Buffer.concat([header, png])),
    options,
  );
  const beta = pageImages(cache.directory, "beta");
  await expect(beta.renderPng(details, fresh, options)).rejects.toThrow(
    "pixels changed",
  );
  await expect(beta.renderPng(page, fresh, options)).rejects.toThrow(
    "Invalid Scout release card header",
  );
});
