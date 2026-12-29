import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ConsoleEnv } from "./context.ts";
import {
  mountSpaFallback,
  mountStaticFiles,
  readConsoleIndex,
} from "./static.ts";

const template =
  '<meta name="console-release" content="__CONSOLE_RELEASE__" />';
let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "console-release-"));
  await Bun.write(path.join(root, "index.html"), template);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true });
});

function client() {
  const app = new Hono<ConsoleEnv>();
  mountStaticFiles(app, root);
  app.get("/api", (c) => c.json({ ok: true }));
  mountSpaFallback(app, root);
  return app;
}

test.each(["1033069", "1.2.3-rc.1+sha"])(
  "serves %s on first load and deep links",
  async (version) => {
    vi.stubEnv("VERSION", version);
    const app = client();
    for (const route of ["/", "/index.html?v=1", "/settings/teams"]) {
      const page = await app.request(route);
      expect(page.status).toBe(200);
      expect(page.headers.get("cache-control")).toBe("no-cache");
      expect(await page.text()).toBe(
        template.replace("__CONSOLE_RELEASE__", version),
      );
    }
    const head = await app.request("/", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    expect(await Bun.file(path.join(root, "index.html")).text()).toBe(template);
  },
);

test("leaves other files, missing assets and API routes alone", async () => {
  vi.stubEnv("VERSION", "1033072");
  await Bun.write(path.join(root, "other.html"), template);
  await Bun.write(path.join(root, "assets/app.js"), template, {
    createPath: true,
  });
  const app = client();
  const other = await app.request("/other.html");
  expect(await other.text()).toBe(template);
  const js = await app.request("/assets/app.js");
  expect(await js.text()).toBe(template);
  expect(js.headers.get("cache-control")).toContain("immutable");
  const missing = await app.request("/assets/old.js");
  expect(missing.status).toBe(404);
  const api = await app.request("/api");
  expect(await api.json()).toEqual({ ok: true });
  await rm(path.join(root, "index.html"));
  const home = await app.request("/");
  expect(home.status).toBe(404);
});

test("rejects malformed release metadata only in enrolled consoles", async () => {
  vi.stubEnv("VERSION", 'bad"><script>');
  await expect(readConsoleIndex(root)).rejects.toThrow(
    "Invalid console image version",
  );
  await Bun.write(path.join(root, "index.html"), "unmarked");
  expect(await readConsoleIndex(root)).toBe("unmarked");
  vi.stubEnv("VERSION", "123");
  await Bun.write(path.join(root, "index.html"), template.repeat(2));
  await expect(readConsoleIndex(root)).rejects.toThrow(
    "Duplicate console release marker",
  );
});
