import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { IntegrationOptions, PageDetails } from "astro-opengraph-images";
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
  const prod = releaseCards(directory, "prod").renderPng;
  const beta = releaseCards(directory, "beta").renderPng;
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
  expect(result).toEqual(Buffer.from("first"));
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
    expect(await cache.beta({ ...page, ...change }, fresh, options)).toEqual(
      Buffer.from("fresh"),
    );
  }
  for (const variant of [
    { ...options, width: 600 },
    { ...options, height: 300 },
    { ...options, fonts: [{ name: "Spiegel", data: Buffer.from("changed") }] },
  ] satisfies IntegrationOptions[]) {
    expect(await cache.beta(page, fresh, variant)).toEqual(
      Buffer.from("fresh"),
    );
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
