import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { connectLocalPromotionBrowser } from "./local-browser.ts";

const directories: string[] = [];
const servers: { stop: (force: boolean) => Promise<void> }[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop(true);
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true });
});

async function socket() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "storm-browser-"));
  directories.push(directory);
  return path.join(directory, "browser.sock");
}

it("forwards authorized /v1 calls to the daemon and refuses the rest", async () => {
  const unix = await socket();
  const calls: { method: string; path: string; body: string }[] = [];
  servers.push(
    Bun.serve({
      unix,
      fetch: async (request) => {
        const { pathname, search } = new URL(request.url);
        calls.push({
          method: request.method,
          path: `${pathname}${search}`,
          body: await request.text(),
        });
        return pathname === "/status"
          ? Response.json({ ok: true })
          : Response.json({ code: "not_found" }, { status: 404 });
      },
    }),
  );
  const browser = await connectLocalPromotionBrowser(unix);
  try {
    const headers = { authorization: `Bearer ${browser.token}` };
    const forwarded = await fetch(`${browser.baseUrl}/v1/tabs/open?a=1`, {
      method: "POST",
      headers,
      body: '{"url":"fixture"}',
    });
    expect(forwarded.status).toBe(404);
    expect(await forwarded.json()).toEqual({ code: "not_found" });
    const denied = await fetch(`${browser.baseUrl}/v1/profiles`);
    expect(denied.status).toBe(401);
    const outside = await fetch(`${browser.baseUrl}/shutdown`, { headers });
    expect(outside.status).toBe(404);
    expect(calls).toEqual([
      { method: "GET", path: "/status", body: "" },
      {
        method: "POST",
        path: "/v1/tabs/open?a=1",
        body: '{"url":"fixture"}',
      },
    ]);
  } finally {
    await browser.close();
  }
});

it("says how to start a daemon that is not running", async () => {
  await expect(connectLocalPromotionBrowser(await socket())).rejects.toThrow(
    "toolkit browser daemon start",
  );
});
