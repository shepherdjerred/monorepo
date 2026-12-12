import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createFacetApp } from "../app.ts";
import { InMemoryFacetStore } from "../v1/stores/in-memory-store.ts";
import { WEB_UI_CSP } from "../web-ui.ts";

const TOKEN = "owner-token";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "tasknotes-web-ui-"));
  await Bun.write(
    path.join(root, "index.html"),
    "<!doctype html><title>TaskNotes</title>",
  );
  await Bun.write(path.join(root, "facet-sw.js"), "// service worker");
  await Bun.write(
    path.join(root, "facet.webmanifest"),
    JSON.stringify({ name: "Facet" }),
  );
  await Bun.write(path.join(root, "facet-192.png"), "png-bytes");
  await mkdir(path.join(root, "assets"));
  await Bun.write(path.join(root, "assets", "app.js"), "asset-body");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function app() {
  return createFacetApp({
    store: new InMemoryFacetStore(),
    getAuthToken: () => TOKEN,
    webRoot: root,
  });
}

function expectSecurityHeaders(response: Response): void {
  expect(response.headers.get("content-security-policy")).toBe(WEB_UI_CSP);
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("x-frame-options")).toBe("DENY");
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
}

test("serves the client without a token and keeps sync gated", async () => {
  const client = app();
  const page = await client.request("/");
  expect(page.status).toBe(200);
  expect(await page.text()).toContain("TaskNotes");
  expectSecurityHeaders(page);
  expect(page.headers.get("cache-control")).toBe("no-cache");

  const asset = await client.request("/assets/app.js");
  expect(asset.status).toBe(200);
  expect(await asset.text()).toBe("asset-body");
  expectSecurityHeaders(asset);
  expect(asset.headers.get("cache-control")).toBe(
    "public, max-age=31536000, immutable",
  );

  const route = await client.request("/inbox");
  expect(route.status).toBe(200);
  expect(await route.text()).toContain("TaskNotes");
  expectSecurityHeaders(route);
  expect(route.headers.get("cache-control")).toBe("no-cache");

  const sw = await client.request("/facet-sw.js");
  expect(sw.status).toBe(200);
  expectSecurityHeaders(sw);
  expect(sw.headers.get("cache-control")).toBe("no-cache");

  const manifest = await client.request("/facet.webmanifest");
  expect(manifest.status).toBe(200);
  expectSecurityHeaders(manifest);
  expect(manifest.headers.get("cache-control")).toBe("no-cache");

  const icon = await client.request("/facet-192.png");
  expect(icon.status).toBe(200);
  expectSecurityHeaders(icon);
  expect(icon.headers.get("cache-control")).toBe("public, max-age=3600");

  const missing = await client.request("/assets/missing.js");
  expect(missing.status).toBe(404);

  const head = await client.request("/", { method: "HEAD" });
  expect(head.status).toBe(200);
  expect(await head.text()).toBe("");
  expectSecurityHeaders(head);
  expect(head.headers.get("cache-control")).toBe("no-cache");

  const headAsset = await client.request("/assets/app.js", { method: "HEAD" });
  expect(headAsset.status).toBe(200);
  expectSecurityHeaders(headAsset);
  expect(headAsset.headers.get("cache-control")).toBe(
    "public, max-age=31536000, immutable",
  );

  const sync = await client.request("/api/v1/sync", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ commands: [] }),
  });
  expect(sync.status).toBe(401);
});

test("does not serve a path that escapes the client directory", async () => {
  const outside = path.join(root, "..", "tasknotes-secret.txt");
  await Bun.write(outside, "secret-body");
  try {
    const escaped = await app().request("/assets/../../tasknotes-secret.txt");
    expect(escaped.status).not.toBe(200);
    expect(await escaped.text()).not.toContain("secret-body");
  } finally {
    await rm(outside, { force: true });
  }
});
