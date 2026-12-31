import { tmpdir } from "node:os";
import { afterAll, beforeAll, expect, test } from "vitest";
import { Hono } from "hono";
import { addClientFiles } from "./client-files.ts";
import { World } from "#account/server/test-world.ts";

const root = `${tmpdir()}/storm-account-files-${crypto.randomUUID()}/client`;
const app = new Hono();
addClientFiles(app, root);

const FILES = {
  "index.html": "current",
  "next.html": "redesigned",
  "site.webmanifest": "{}",
  "assets/next-made_up.js": "export {};",
  "storm/brand/mark.svg": "<svg/>",
  "../secret.txt": "outside the build",
};

beforeAll(async () => {
  for (const [name, text] of Object.entries(FILES))
    await Bun.write(`${root}/${name}`, text);
});
afterAll(async () => {
  for (const name of Object.keys(FILES))
    await Bun.file(`${root}/${name}`).delete();
});

test.each([
  ["/assets/next-made_up.js", "text/javascript", "immutable"],
  ["/storm/brand/mark.svg", "image/svg+xml", "max-age=3600"],
  ["/site.webmanifest", "application/manifest+json", "max-age=3600"],
])("serves %s", async (path, type, cache) => {
  const response = await app.request(path);
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Type")).toContain(type);
  expect(response.headers.get("Cache-Control")).toContain(cache);
});

test.each([
  "/next.html",
  "/storm/brand",
  "/storm/missing.svg",
  "/storm/..%2f..%2fsecret.txt",
  "/storm/%2e%2e/%2e%2e/secret.txt",
  "/assets/..%2findex.html",
  "/assets/.hidden",
  "/storm//etc/passwd",
])("has nothing at %s", async (path) => {
  const response = await app.request(path);
  expect(response.status).toBe(404);
});

test("the flag decides which site /settings is", async () => {
  const world = new World(root);
  world.app = world.build();
  const body = async () => {
    const response = await world.app.request("/settings");
    return response.text();
  };
  expect(await body()).toBe("current");
  world.redesigned = true;
  expect(await body()).toBe("redesigned");
});
