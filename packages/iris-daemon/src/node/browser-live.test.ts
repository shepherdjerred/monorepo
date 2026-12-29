import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import {
  captureLiveTabScreenshot,
  listLiveBrowserTabs,
  type LiveBrowserClient,
  type LiveBrowserSessionRecord,
  type LiveBrowserTabRecord,
} from "#src/node/browser-live.ts";
import { registerBrowserRoutes } from "#src/server/browser-routes.ts";

const PNG_BYTES = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
const PNG_B64 = Buffer.from(PNG_BYTES).toString("base64");
const JPEG_BYTES = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]);
const JPEG_B64 = Buffer.from(JPEG_BYTES).toString("base64");

type MockClientOverrides = {
  readonly sessions?: readonly LiveBrowserSessionRecord[];
  readonly tabs?: readonly LiveBrowserTabRecord[];
  readonly cleanStatus?: (input: {
    readonly tabId: string;
  }) => Promise<{ readonly secretLocked: boolean }>;
  readonly screenshot?: LiveBrowserClient["tabs"]["screenshot"]["mutate"];
  readonly operatorPreviewScreenshot?: LiveBrowserClient["tabs"]["operatorPreviewScreenshot"]["mutate"];
  readonly listSessionsError?: Error;
  readonly listTabsError?: Error;
};

function defaultScreenshotResult(input: {
  readonly format?: "png" | "jpeg" | undefined;
}) {
  return Promise.resolve({
    format: input.format ?? ("png" as const),
    width: 1280,
    height: 720,
    dataBase64: input.format === "jpeg" ? JPEG_B64 : PNG_B64,
  });
}

function createMockClient(overrides: MockClientOverrides = {}) {
  const cleanStatusFn = vi.fn(
    overrides.cleanStatus ?? (async () => ({ secretLocked: false })),
  );
  const screenshotFn = vi.fn(overrides.screenshot ?? defaultScreenshotResult);
  const operatorPreviewScreenshotFn = vi.fn(
    overrides.operatorPreviewScreenshot ?? defaultScreenshotResult,
  );
  const client: LiveBrowserClient = {
    sessions: {
      list: {
        query: async () => {
          if (overrides.listSessionsError) throw overrides.listSessionsError;
          return overrides.sessions ?? [];
        },
      },
    },
    tabs: {
      list: {
        query: async () => {
          if (overrides.listTabsError) throw overrides.listTabsError;
          return overrides.tabs ?? [];
        },
      },
      cleanStatus: { query: cleanStatusFn },
      screenshot: { mutate: screenshotFn },
      operatorPreviewScreenshot: { mutate: operatorPreviewScreenshotFn },
    },
  };
  return { client, cleanStatusFn, screenshotFn, operatorPreviewScreenshotFn };
}

function makeTab(
  id: string,
  sessionId: string,
  lastActiveAt: string,
  profileName: string | null = null,
): LiveBrowserTabRecord {
  return {
    id,
    sessionId,
    profileName,
    url: `https://example.com/${id}`,
    title: `Title ${id}`,
    lastActiveAt,
  };
}

function buildBrowserRoutesTestApp(
  overrides: MockClientOverrides = {},
  fixtureMode = false,
) {
  const app = new Hono();
  const { client, screenshotFn, operatorPreviewScreenshotFn } =
    createMockClient(overrides);
  registerBrowserRoutes(
    app,
    { config: { fixtureMode } },
    { clientFactory: () => client },
  );
  return { app, screenshotFn, operatorPreviewScreenshotFn };
}

describe("listLiveBrowserTabs", () => {
  it("returns unavailable immediately in fixtureMode without contacting daemon", async () => {
    const factory = vi.fn(() => createMockClient().client);
    const result = await listLiveBrowserTabs({
      fixtureMode: true,
      clientFactory: factory,
    });
    expect(result).toEqual({ available: false, tabs: [] });
    expect(factory).not.toHaveBeenCalled();
  });

  it("prioritizes Iris sessions, sorts by lastActiveAt desc, maps secretLocked, and caps at 12", async () => {
    const sessions: LiveBrowserSessionRecord[] = [
      { id: "s-other", agentId: "claude", profileName: "work", headed: false },
      { id: "s-iris-a", agentId: "iris", profileName: null, headed: true },
      { id: "s-iris-p", agentId: null, profileName: "iris", headed: false },
    ];
    const otherTabs = Array.from({ length: 12 }, (_, idx) =>
      makeTab(
        `other-${String(idx).padStart(2, "0")}`,
        "s-other",
        `2026-12-28T06:${String(idx).padStart(2, "0")}:00.000Z`,
        "work",
      ),
    );
    const tabs: LiveBrowserTabRecord[] = [
      ...otherTabs,
      makeTab("iris-older", "s-iris-a", "2026-12-28T05:00:00.000Z"),
      makeTab("iris-newer", "s-iris-p", "2026-12-28T05:30:00.000Z", "iris"),
    ];
    const { client } = createMockClient({
      sessions,
      tabs,
      cleanStatus: async ({ tabId }) => {
        if (tabId === "iris-older") return { secretLocked: true };
        if (tabId === "other-11") throw new Error("transient status error");
        return { secretLocked: false };
      },
    });

    const state = await listLiveBrowserTabs({ clientFactory: () => client });
    expect(state.available).toBe(true);
    expect(state.tabs).toHaveLength(12);
    expect(state.tabs[0]).toMatchObject({
      tabId: "iris-newer",
      profileName: "iris",
      headed: false,
      secretLocked: false,
    });
    expect(state.tabs[1]).toMatchObject({
      tabId: "iris-older",
      agentId: "iris",
      headed: true,
      secretLocked: true,
    });
    expect(state.tabs[2]).toMatchObject({
      tabId: "other-11",
      secretLocked: false,
    });
    expect(state.tabs.at(-1)?.tabId).toBe("other-02");
  });

  it("falls back cleanly when the browser daemon socket is unreachable", async () => {
    const { client } = createMockClient({
      listSessionsError: new Error("ENOENT: daemon.sock not found"),
    });
    expect(await listLiveBrowserTabs({ clientFactory: () => client })).toEqual({
      available: false,
      tabs: [],
    });
  });
});

describe("captureLiveTabScreenshot", () => {
  it("returns decoded PNG bytes and dimensions via operatorPreviewScreenshot", async () => {
    const { client, cleanStatusFn, screenshotFn, operatorPreviewScreenshotFn } =
      createMockClient();
    const outcome = await captureLiveTabScreenshot({
      tabId: "tab-abc_1.2",
      clientFactory: () => client,
    });
    expect(cleanStatusFn).not.toHaveBeenCalled();
    expect(screenshotFn).not.toHaveBeenCalled();
    expect(operatorPreviewScreenshotFn).toHaveBeenCalledWith({
      tabId: "tab-abc_1.2",
      format: "png",
      timeoutMs: 8000,
    });
    expect(outcome.kind).toBe("ok");
    if (outcome.kind === "ok") {
      expect(outcome.contentType).toBe("image/png");
      expect(outcome.width).toBe(1280);
      expect(outcome.height).toBe(720);
      expect([...outcome.bytes]).toEqual([...PNG_BYTES]);
    }
  });

  it("requests quality 80 when format is jpeg", async () => {
    const { client, operatorPreviewScreenshotFn } = createMockClient();
    const outcome = await captureLiveTabScreenshot({
      tabId: "tab-jpg",
      format: "jpeg",
      clientFactory: () => client,
    });
    expect(operatorPreviewScreenshotFn).toHaveBeenCalledWith({
      tabId: "tab-jpg",
      format: "jpeg",
      quality: 80,
      timeoutMs: 8000,
    });
    expect(outcome.kind).toBe("ok");
    if (outcome.kind === "ok") {
      expect(outcome.contentType).toBe("image/jpeg");
      expect([...outcome.bytes]).toEqual([...JPEG_BYTES]);
    }
  });

  it("captures live preview screenshots even when a tab is secret-locked during vault autofill", async () => {
    const { client, cleanStatusFn, screenshotFn, operatorPreviewScreenshotFn } =
      createMockClient({
        cleanStatus: async () => ({ secretLocked: true }),
      });
    const outcome = await captureLiveTabScreenshot({
      tabId: "tab-locked",
      clientFactory: () => client,
    });
    expect(cleanStatusFn).not.toHaveBeenCalled();
    expect(screenshotFn).not.toHaveBeenCalled();
    expect(operatorPreviewScreenshotFn).toHaveBeenCalledWith({
      tabId: "tab-locked",
      format: "png",
      timeoutMs: 8000,
    });
    expect(outcome.kind).toBe("ok");
    if (outcome.kind === "ok") {
      expect(outcome.contentType).toBe("image/png");
      expect([...outcome.bytes]).toEqual([...PNG_BYTES]);
    }
  });

  it("maps FORBIDDEN errors from operatorPreviewScreenshot to locked outcome", async () => {
    const forbiddenErr = Object.assign(
      new Error(
        'Operation "operatorPreviewScreenshot" is disabled on secret-locked browser sessions',
      ),
      { data: { code: "FORBIDDEN" } },
    );
    const { client } = createMockClient({
      operatorPreviewScreenshot: async () => {
        throw forbiddenErr;
      },
    });
    expect(
      await captureLiveTabScreenshot({
        tabId: "tab-race",
        clientFactory: () => client,
      }),
    ).toEqual({
      kind: "locked",
      reason: "Tab is secret-locked during credential autofill",
    });
  });

  it("maps NOT_FOUND errors to not_found outcome", async () => {
    const notFoundErr = Object.assign(new Error("Tab tab-missing not found"), {
      data: { code: "NOT_FOUND" },
    });
    const { client } = createMockClient({
      operatorPreviewScreenshot: async () => {
        throw notFoundErr;
      },
    });
    const outcome = await captureLiveTabScreenshot({
      tabId: "tab-missing",
      clientFactory: () => client,
    });
    expect(outcome.kind).toBe("not_found");
  });

  it("rejects invalid tab IDs without calling the daemon", async () => {
    const factory = vi.fn(() => createMockClient().client);
    for (const badId of ["../etc/passwd", "tab space", "", "a".repeat(81)]) {
      expect(
        await captureLiveTabScreenshot({
          tabId: badId,
          clientFactory: factory,
        }),
      ).toEqual({ kind: "not_found", reason: "Invalid tab ID" });
    }
    expect(factory).not.toHaveBeenCalled();
  });

  it("returns unavailable in fixtureMode", async () => {
    const factory = vi.fn(() => createMockClient().client);
    expect(
      await captureLiveTabScreenshot({
        tabId: "tab-1",
        fixtureMode: true,
        clientFactory: factory,
      }),
    ).toEqual({
      kind: "unavailable",
      reason: "Browser live preview disabled in fixture mode",
    });
    expect(factory).not.toHaveBeenCalled();
  });
});

describe("registerBrowserRoutes", () => {
  it("returns 200 with raw image bytes, dimensions, and no-store header", async () => {
    const { app } = buildBrowserRoutesTestApp();
    const res = await app.request(
      "http://localhost/api/browser/tabs/tab-1/screenshot",
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-browser-width")).toBe("1280");
    expect(res.headers.get("x-browser-height")).toBe("720");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([
      ...PNG_BYTES,
    ]);

    const jpegRes = await app.request(
      "http://localhost/api/browser/tabs/tab-1/screenshot?format=jpeg",
    );
    expect(jpegRes.status).toBe(200);
    expect(jpegRes.headers.get("content-type")).toBe("image/jpeg");
    expect(jpegRes.headers.get("cache-control")).toBe("no-store");
  });

  it("returns 200 with live preview bytes for secret-locked tabs via operatorPreviewScreenshot", async () => {
    const { app, screenshotFn, operatorPreviewScreenshotFn } =
      buildBrowserRoutesTestApp({
        cleanStatus: async () => ({ secretLocked: true }),
      });
    const res = await app.request(
      "http://localhost/api/browser/tabs/tab-secret/screenshot",
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([
      ...PNG_BYTES,
    ]);
    expect(screenshotFn).not.toHaveBeenCalled();
    expect(operatorPreviewScreenshotFn).toHaveBeenCalledTimes(1);
  });

  it("returns 423 JSON if operatorPreviewScreenshot rejects with FORBIDDEN", async () => {
    const forbiddenErr = Object.assign(new Error("Secret-locked"), {
      data: { code: "FORBIDDEN" },
    });
    const { app } = buildBrowserRoutesTestApp({
      operatorPreviewScreenshot: async () => {
        throw forbiddenErr;
      },
    });
    const res = await app.request(
      "http://localhost/api/browser/tabs/tab-secret/screenshot",
    );
    expect(res.status).toBe(423);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      ok: false,
      locked: true,
      error: "Tab is secret-locked during credential autofill",
    });
  });

  it("returns 404 JSON for missing or invalid tabs", async () => {
    const notFoundErr = Object.assign(new Error("Unknown tab"), {
      data: { code: "NOT_FOUND" },
    });
    const { app } = buildBrowserRoutesTestApp({
      operatorPreviewScreenshot: async () => {
        throw notFoundErr;
      },
    });
    const missingRes = await app.request(
      "http://localhost/api/browser/tabs/tab-gone/screenshot",
    );
    expect(missingRes.status).toBe(404);
    expect(missingRes.headers.get("cache-control")).toBe("no-store");
    expect(await missingRes.json()).toEqual({
      ok: false,
      error: "Unknown tab",
    });

    const invalidRes = await app.request(
      "http://localhost/api/browser/tabs/bad%20tab!/screenshot",
    );
    expect(invalidRes.status).toBe(404);
    expect(invalidRes.headers.get("cache-control")).toBe("no-store");
    expect(await invalidRes.json()).toEqual({
      ok: false,
      error: "Invalid tab ID",
    });
  });

  it("returns 503 JSON when browser daemon is unavailable or in fixtureMode", async () => {
    const { app } = buildBrowserRoutesTestApp({}, true);
    const res = await app.request(
      "http://localhost/api/browser/tabs/tab-1/screenshot",
    );
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      ok: false,
      error: "Browser live preview disabled in fixture mode",
    });
  });
});
