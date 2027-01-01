import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { BrowserManager } from "#core/manager.ts";
import {
  BrowserIdpiBlockedError,
  BrowserNotFoundError,
  BrowserOperationError,
} from "#core/types.ts";
import { BrowserPolicyError } from "#security/policy.ts";
import { createBearerScopeResolver } from "#server/app.ts";
import { mapRestError, readOptionalJson } from "#server/rest-shim-helpers.ts";
import { mountRestShim } from "#server/rest-shim.ts";
import { withTestManager } from "./test-manager.ts";

const AUTH_HEADERS = {
  authorization: "Bearer secret-tok",
  "content-type": "application/json",
};

async function withRestApp(
  run: (ctx: {
    readonly app: Hono;
    readonly manager: BrowserManager;
  }) => Promise<void>,
): Promise<void> {
  await withTestManager("browser-rest-shim-test-", async (manager) => {
    const app = new Hono();
    const resolveScope = createBearerScopeResolver(
      new Map([["secret-tok", "local"]]),
    );
    mountRestShim(app, manager, resolveScope);
    await run({ app, manager });
  });
}

async function reqStatus(
  app: Hono,
  url: string,
  init?: RequestInit,
): Promise<number> {
  const res = await app.request(url, { headers: AUTH_HEADERS, ...init });
  return res.status;
}

async function reqJson(
  app: Hono,
  url: string,
  init?: RequestInit,
): Promise<unknown> {
  const res = await app.request(url, { headers: AUTH_HEADERS, ...init });
  expect(res.status).toBe(200);
  return res.json();
}

describe("REST shim error mapping and helpers", () => {
  it("maps every error class to stable status and body", () => {
    expect(
      mapRestError(
        new BrowserOperationError({
          code: "pairing_broken",
          status: 409,
          message: "navigated",
          retryable: true,
          dispatched: false,
          details: { step: "capture" },
        }),
      ),
    ).toEqual({
      status: 409,
      body: {
        error: "navigated",
        code: "pairing_broken",
        retryable: true,
        dispatched: false,
        details: { step: "capture" },
      },
    });

    expect(mapRestError(new BrowserPolicyError("FORBIDDEN", "denied"))).toEqual(
      {
        status: 403,
        body: { error: "denied", code: "forbidden", retryable: false },
      },
    );

    expect(
      mapRestError(new BrowserPolicyError("BAD_REQUEST", "bad url")),
    ).toEqual({
      status: 400,
      body: { error: "bad url", code: "bad_request", retryable: false },
    });

    expect(
      mapRestError(new BrowserIdpiBlockedError("prompt injection")),
    ).toEqual({
      status: 403,
      body: {
        error: "prompt injection",
        code: "idpi_blocked",
        retryable: false,
      },
    });

    expect(mapRestError(new BrowserNotFoundError("tab missing"))).toEqual({
      status: 404,
      body: { error: "tab missing", code: "not_found", retryable: false },
    });

    const parsed = z.object({ a: z.string() }).safeParse({});
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      const mapped = mapRestError(parsed.error);
      expect(mapped.status).toBe(400);
      expect(mapped.body.code).toBe("invalid_request");
    }

    expect(
      mapRestError(new Error("page.goto: net::ERR_NAME_NOT_RESOLVED")),
    ).toEqual({
      status: 500,
      body: {
        error: "page.goto: net::ERR_NAME_NOT_RESOLVED",
        code: "navigation_failed",
        retryable: true,
        details: { netError: "ERR_NAME_NOT_RESOLVED", requestSent: false },
      },
    });

    expect(
      mapRestError(new Error("page.goto: net::ERR_CONNECTION_RESET")),
    ).toEqual({
      status: 500,
      body: {
        error: "page.goto: net::ERR_CONNECTION_RESET",
        code: "navigation_failed",
        retryable: false,
        details: { netError: "ERR_CONNECTION_RESET", requestSent: "unknown" },
      },
    });

    expect(mapRestError("boom")).toEqual({
      status: 500,
      body: { error: "boom", code: "internal", retryable: false },
    });
  });

  it("reads optional JSON safely on empty or invalid bodies", async () => {
    expect(
      await readOptionalJson(
        new Request("http://local/test", {
          method: "POST",
          body: JSON.stringify({ ok: true }),
        }),
      ),
    ).toEqual({ ok: true });
    expect(
      await readOptionalJson(
        new Request("http://local/test", { method: "POST", body: "not-json" }),
      ),
    ).toEqual({});
  });
});

describe("REST shim routes", () => {
  it("handles status, profiles, and sessions endpoints", async () => {
    await withRestApp(async ({ app, manager }) => {
      vi.spyOn(manager.profiles, "read").mockResolvedValue({
        id: "subhd",
        name: "subhd",
        state: "stopped",
        running: false,
        headed: false,
        sessionId: null,
        extensionsLoaded: [],
        tabCount: 0,
        lastActiveAt: null,
        locked: false,
      });
      vi.spyOn(manager.profiles, "deleteTemporary").mockResolvedValue({
        deleted: true,
      });
      const now = new Date().toISOString();
      const fakeSession = {
        id: "sess-1",
        scope: "local" as const,
        engine: "chromium" as const,
        mode: "persistent-profile" as const,
        profileName: "subhd",
        agentId: null,
        worktree: null,
        headed: true,
        extensionsLoaded: [],
        createdAt: now,
        lastActiveAt: now,
        expiresAt: now,
        tabIds: [],
        openPages: 0,
      };
      vi.spyOn(manager, "startProfile").mockResolvedValue(fakeSession);
      vi.spyOn(manager, "stopProfile").mockResolvedValue(true);
      vi.spyOn(manager, "createSession").mockResolvedValue(fakeSession);
      vi.spyOn(manager, "readSession").mockReturnValue(fakeSession);
      vi.spyOn(manager, "revokeSession").mockResolvedValue(true);
      vi.spyOn(manager, "listTabs").mockResolvedValue([]);

      expect(await reqStatus(app, "/status")).toBe(200);
      expect(await reqStatus(app, "/v1/profiles")).toBe(200);
      expect(await reqStatus(app, "/v1/profiles/subhd")).toBe(200);
      expect(
        await reqStatus(app, "/v1/profiles/subhd", { method: "DELETE" }),
      ).toBe(200);
      expect(
        await reqStatus(app, "/v1/profiles/subhd/start", {
          method: "POST",
          body: JSON.stringify({
            headed: true,
            viewport: { width: 800, height: 600 },
          }),
        }),
      ).toBe(200);
      expect(
        await reqStatus(app, "/v1/profiles/subhd/stop", { method: "POST" }),
      ).toBe(200);
      expect(
        await reqStatus(app, "/v1/sessions", {
          method: "POST",
          body: JSON.stringify({}),
        }),
      ).toBe(200);
      expect(await reqStatus(app, "/v1/sessions/sess-1")).toBe(200);
      expect(
        await reqStatus(app, "/v1/sessions/sess-1", { method: "DELETE" }),
      ).toBe(200);
      expect(await reqStatus(app, "/v1/sessions/sess-1/tabs")).toBe(200);
    });
  });

  it("handles tab mutation endpoints", async () => {
    await withRestApp(async ({ app, manager }) => {
      const now = new Date().toISOString();
      const fakeTab = {
        id: "tab-1",
        sessionId: "sess-1",
        profileName: null,
        url: "https://example.com",
        title: "Example",
        activeFrameUrl: null,
        createdAt: now,
        lastActiveAt: now,
      };
      vi.spyOn(manager, "openTab").mockResolvedValue(fakeTab);
      vi.spyOn(manager, "navigate").mockResolvedValue(fakeTab);
      vi.spyOn(manager, "addInitScript").mockResolvedValue({ ok: true });
      vi.spyOn(manager, "evaluate").mockResolvedValue({
        tabId: "tab-1",
        result: 42,
        untrustedContent: false,
      });
      vi.spyOn(manager, "wait").mockResolvedValue({ ok: true });
      vi.spyOn(manager, "action").mockResolvedValue({
        tabId: "tab-1",
        kind: "click",
        ok: true,
        url: "https://example.com",
        postState: {
          status: "succeeded",
          signal: "no_terminal_change",
          dispatch: "acknowledged",
          elapsedMs: 5,
          before: { url: "https://example.com", dialogOpen: false },
          after: { url: "https://example.com", dialogOpen: false },
        },
      });
      vi.spyOn(manager.reports, "create").mockResolvedValue("rpt_1");
      vi.spyOn(manager, "switchFrame").mockResolvedValue({
        tabId: "tab-1",
        frameUrl: "https://example.com/frame",
        frameName: "f1",
        availableFrames: [],
      });
      vi.spyOn(manager, "closeTabUnlessLast").mockResolvedValue({
        closed: true,
        kept: false,
      });

      const opened = await reqJson(app, "/v1/tabs/open", {
        method: "POST",
        body: JSON.stringify({
          sessionId: "sess-1",
          url: "https://example.com",
        }),
      });
      expect(opened).toMatchObject({ tabId: "tab-1" });

      expect(
        await reqStatus(app, "/v1/tabs/tab-1/navigate", {
          method: "POST",
          body: JSON.stringify({ url: "https://example.com" }),
        }),
      ).toBe(200);
      expect(
        await reqStatus(app, "/v1/tabs/tab-1/init-script", {
          method: "POST",
          body: JSON.stringify({ script: "window.__x = 1;" }),
        }),
      ).toBe(200);
      expect(
        await reqStatus(app, "/v1/tabs/tab-1/evaluate", {
          method: "POST",
          body: JSON.stringify({ expression: "1 + 1", timeoutMs: 5000 }),
        }),
      ).toBe(200);
      expect(
        await reqStatus(app, "/v1/tabs/tab-1/wait", {
          method: "POST",
          body: JSON.stringify({ selector: "#ready" }),
        }),
      ).toBe(200);

      const acted = await reqJson(app, "/v1/tabs/tab-1/action", {
        method: "POST",
        body: JSON.stringify({ kind: "click", selector: "#btn" }),
      });
      expect(acted).toMatchObject({
        success: true,
        result: { clicked: true },
      });

      expect(
        await reqStatus(app, "/v1/tabs/tab-1/report", {
          method: "POST",
          body: JSON.stringify({ reason: "captcha shown" }),
        }),
      ).toBe(200);
      expect(
        await reqStatus(app, "/v1/tabs/tab-1/frame", {
          method: "POST",
          body: JSON.stringify({ target: "main" }),
        }),
      ).toBe(200);
      expect(
        await reqStatus(app, "/v1/tabs/tab-1/close", {
          method: "POST",
          body: JSON.stringify({ keepLastHeadedPage: true }),
        }),
      ).toBe(200);
    });
  });
});

describe("REST shim tab read routes", () => {
  it("handles tab read, screenshot, snapshot, and element state endpoints", async () => {
    await withRestApp(async ({ app, manager }) => {
      vi.spyOn(manager, "capture").mockResolvedValue({
        tabId: "tab-1",
        status: "ok",
        url: "https://example.com",
        title: "Example",
        capturedAt: new Date().toISOString(),
        epoch: { frameId: "f1", loaderId: "l1", domEpoch: "1" },
        pairing: { navigated: false, captureDurationMs: 12 },
        omittedFrames: 0,
        untrustedContent: false,
        idpiNotice: "",
        image: {
          format: "png",
          coordinateSpace: "viewport",
          bytes: 4,
          base64: Buffer.from("test").toString("base64"),
        },
        snapshot: { filter: "all", nodeCount: 0, nodes: [] },
      });
      vi.spyOn(manager, "getHtml").mockResolvedValue({
        url: "https://example.com",
        html: "<p>ok</p>",
      });
      vi.spyOn(manager, "networkCapture").mockReturnValue([]);
      vi.spyOn(manager, "snapshot").mockResolvedValue({
        tabId: "tab-1",
        url: "https://example.com",
        title: "Example",
        text: "",
        rawText: "",
        nodes: [],
        isDiff: false,
        truncated: false,
        untrustedContent: false,
        boundaryNonce: "n1",
        idpiNotice: "",
      });
      vi.spyOn(manager, "accessibilitySnapshot").mockResolvedValue({
        tabId: "tab-1",
        mode: "accessibility",
        url: "https://example.com",
        title: "Example",
        epoch: { frameId: "f1", loaderId: "l1", domEpoch: "1" },
        nodes: [],
        dialogScoped: false,
        omittedFrames: 0,
        untrustedContent: false,
        idpiNotice: "",
      });
      vi.spyOn(manager, "screenshot").mockResolvedValue({
        tabId: "tab-1",
        format: "png",
        width: 1280,
        height: 720,
        dataBase64: Buffer.from("png-bytes").toString("base64"),
      });
      const usesA11y = vi
        .spyOn(manager, "usesAccessibilityRefs")
        .mockReturnValue(false);
      vi.spyOn(manager, "queryElement").mockResolvedValue({
        count: 1,
        visible: true,
        enabled: true,
        attributeValue: "val",
      });
      vi.spyOn(manager, "readElementState").mockResolvedValue({
        visible: true,
        onScreen: true,
        enabled: false,
        attributeValue: "checked-val",
      });

      expect(await reqStatus(app, "/v1/tabs/tab-1/capture")).toBe(200);
      expect(await reqStatus(app, "/v1/tabs/tab-1/html")).toBe(200);
      expect(
        await reqStatus(
          app,
          "/v1/tabs/tab-1/network?urlContains=api&limit=10&clear=true",
        ),
      ).toBe(200);
      expect(
        await reqStatus(
          app,
          "/v1/tabs/tab-1/snapshot?interactive=true&diff=true&selector=main&depth=3&maxChars=5000",
        ),
      ).toBe(200);
      expect(
        await reqStatus(
          app,
          "/v1/tabs/tab-1/snapshot?mode=accessibility&selector=main&depth=2",
        ),
      ).toBe(200);
      expect(await reqStatus(app, "/v1/tabs/tab-1/screenshot")).toBe(200);

      const rawShot = await app.request(
        "/v1/tabs/tab-1/screenshot?format=jpeg&fullPage=true&raw=true",
        { headers: AUTH_HEADERS },
      );
      expect(rawShot.status).toBe(200);
      expect(await rawShot.text()).toBe("png-bytes");

      expect(await reqJson(app, "/v1/tabs/tab-1/visible?selector=e1")).toEqual({
        visible: true,
      });
      expect(
        await reqJson(
          app,
          "/v1/tabs/tab-1/visible?selector=%23btn&checked=true",
        ),
      ).toEqual({ visible: true, onScreen: true });
      expect(
        await reqJson(
          app,
          "/v1/tabs/tab-1/enabled?selector=%23btn&checked=true",
        ),
      ).toEqual({ enabled: false });
      expect(
        await reqJson(app, "/v1/tabs/tab-1/attr?selector=e1&name=href"),
      ).toEqual({ value: "val" });

      usesA11y.mockReturnValue(true);
      expect(
        await reqJson(app, "/v1/tabs/tab-1/attr?selector=e1&name=href"),
      ).toEqual({ value: "checked-val" });
    });
  });
});
