import { readdir, readFile } from "node:fs/promises";
import nodePath from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { assertAuthRouteReachable } from "#lib/screenshot/auth-flow.ts";
import {
  type BrowserDriverClient,
  captureScreenshot,
} from "#lib/screenshot/browser-driver.ts";
import { createBrowserLease } from "#lib/screenshot/browser-lease.ts";
import { useTempDirectories } from "#test/support/temp-directories.ts";

const makeTempDir = useTempDirectories("toolkit-browser-tend-");

const PNG_HEADER = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function makeFakeClient(overrides: Partial<BrowserDriverClient> = {}): {
  client: BrowserDriverClient;
  events: string[];
} {
  const events: string[] = [];
  const client: BrowserDriverClient = {
    createSession: (input) => {
      events.push(
        `createSession:${input.colorScheme ?? "default"}:${input.viewport ? `${String(input.viewport.width)}x${String(input.viewport.height)}` : "default"}`,
      );
      return Promise.resolve({ id: "ses_test_1" });
    },
    revokeSession: (id) => {
      events.push(`revokeSession:${id}`);
      return Promise.resolve(true);
    },
    openTab: (input) => {
      events.push(`openTab:${input.sessionId}:${input.url}`);
      return Promise.resolve({ id: "tab_test_1", url: input.url });
    },
    waitForSelector: (_tabId, selector) => {
      events.push(`waitForSelector:${selector}`);
      return Promise.resolve();
    },
    currentUrl: () => Promise.resolve("http://localhost:5180/app/"),
    screenshot: (input) => {
      events.push(`screenshot:${input.tabId}:${String(input.fullPage)}`);
      return Promise.resolve(PNG_HEADER);
    },
    closeTab: (tabId) => {
      events.push(`closeTab:${tabId}`);
      return Promise.resolve(true);
    },
    ...overrides,
  };
  return { client, events };
}

describe("first-party browser screenshot driver & lease tracking", () => {
  let tempTendDir = "";
  const prevTendDir = Bun.env["TOOLKIT_TEND_DIR"];

  beforeEach(async () => {
    tempTendDir = await makeTempDir();
    Bun.env["TOOLKIT_TEND_DIR"] = tempTendDir;
  });

  afterEach(() => {
    if (prevTendDir === undefined) {
      delete Bun.env["TOOLKIT_TEND_DIR"];
    } else {
      Bun.env["TOOLKIT_TEND_DIR"] = prevTendDir;
    }
  });

  test("writes valid browser lease JSON and deletes it on release", async () => {
    const handle = await createBrowserLease("ses_123", 10_000);
    const parsed: unknown = JSON.parse(await readFile(handle.filePath, "utf8"));
    expect(parsed).toMatchObject({
      version: 1,
      id: handle.lease.id,
      kind: "browser",
      target: "ses_123",
      ownerPid: process.pid,
    });
    await handle.release();
    expect(await readdir(nodePath.join(tempTendDir, "leases"))).toEqual([]);
  });

  test("configures viewport and theme natively on session creation without blank-page workaround", async () => {
    let observedLeases: string[] = [];
    const { client, events } = makeFakeClient({
      screenshot: async (input) => {
        events.push(`screenshot:${input.tabId}:${String(input.fullPage)}`);
        observedLeases = await readdir(nodePath.join(tempTendDir, "leases"));
        return PNG_HEADER;
      },
    });

    const outPath = nodePath.join(tempTendDir, "out.png");
    const result = await captureScreenshot({
      baseUrl: "http://localhost:4321",
      route: "/",
      outPath,
      theme: "dark",
      viewport: { width: 1280, height: 800 },
      fullPage: true,
      waitForSelector: "main",
      client,
    });

    expect(result.path).toBe(outPath);
    expect(observedLeases).toHaveLength(2);
    expect(events).toEqual([
      "createSession:dark:1280x800",
      "openTab:ses_test_1:http://localhost:4321/",
      "waitForSelector:main",
      "screenshot:tab_test_1:true",
      "closeTab:tab_test_1",
      "revokeSession:ses_test_1",
    ]);
    expect([...(await readFile(outPath))]).toEqual([...PNG_HEADER]);
    expect(await readdir(nodePath.join(tempTendDir, "leases"))).toEqual([]);
  });

  test("cleans up tab, session, and leases when screenshot fails", async () => {
    const { client, events } = makeFakeClient({
      screenshot: () => Promise.reject(new Error("renderer crashed")),
    });

    await expect(
      captureScreenshot({
        baseUrl: "http://localhost:4321",
        route: "/",
        outPath: nodePath.join(tempTendDir, "out.png"),
        waitForSelector: "main",
        client,
      }),
    ).rejects.toThrow("renderer crashed");

    expect(events).toEqual([
      "createSession:default:default",
      "openTab:ses_test_1:http://localhost:4321/",
      "waitForSelector:main",
      "closeTab:tab_test_1",
      "revokeSession:ses_test_1",
    ]);
    expect(await readdir(nodePath.join(tempTendDir, "leases"))).toEqual([]);
  });

  test("validates auth routes and navigates auth login paths", async () => {
    expect(() =>
      assertAuthRouteReachable("scout-dev-login", "/app/dashboard"),
    ).not.toThrow();
    expect(() => assertAuthRouteReachable("scout-dev-login", "/")).toThrow(
      /scout-dev-login/,
    );
    expect(() =>
      assertAuthRouteReachable("streambot-preview-login", "/plex"),
    ).not.toThrow();
    expect(() =>
      assertAuthRouteReachable("streambot-preview-login", "plex"),
    ).toThrow(/streambot-preview-login/);

    const { client, events } = makeFakeClient({
      currentUrl: () => Promise.resolve("http://localhost:5188/plex"),
    });

    await captureScreenshot({
      baseUrl: "http://localhost:5188",
      route: "/plex",
      outPath: nodePath.join(tempTendDir, "streambot.png"),
      authFlow: { flow: "streambot-preview-login" },
      waitForSelector: "main",
      client,
    });

    expect(events).toEqual([
      "createSession:default:default",
      "openTab:ses_test_1:http://localhost:5188/api/auth/discord/start?returnTo=%2Fplex",
      "waitForSelector:main",
      "screenshot:tab_test_1:false",
      "closeTab:tab_test_1",
      "revokeSession:ses_test_1",
    ]);
  });
});
