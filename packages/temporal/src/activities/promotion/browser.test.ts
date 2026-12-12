import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod/v4";
import { PromotionBrowserHttpError } from "./access/browser-http-error.ts";
import {
  PromotionSnapshotBlocked,
  readPromotionBrowserSnapshot,
} from "./access/browser-snapshot.ts";
import {
  createMcserversFlairOpener,
  redditFlairFocusScript,
} from "./access/browser-controls.ts";
import { PromotionBrowser } from "./browser.ts";
import { captchaApplicationScript } from "./browser-scripts.ts";
import { promotionTarget } from "./manifest.ts";
import { redditStandaloneComposer } from "./reddit-discovery/browser-scripts.ts";

function finderSnapshotFixture(blocked?: string) {
  const scans: string[] = [];
  const evaluate = vi.fn(async () => ({
    loggedInUsername: "the_storm_mc",
    challenge: false,
    rateLimited: false,
    retryAfterSeconds: null,
  }));
  const targetId = "reddit-minecraftserverfinder";
  const snapshot = () =>
    readPromotionBrowserSnapshot({
      targetId,
      url: redditStandaloneComposer(targetId)!,
      scope: {},
      options: {
        signal: new AbortController().signal,
        redditAccount: { success: vi.fn(), failure: vi.fn() },
      },
      readSnapshot: async (params) => {
        scans.push(params.toString());
        if (params.get("selector") === blocked)
          throw new PromotionBrowserHttpError(
            "/snapshot",
            403,
            JSON.stringify({
              error: "snapshot blocked by IDPI scanner: fixture",
            }),
          );
        return {
          idpiNotice: "UNTRUSTED CONTENT",
          untrustedContent: true,
          nodes: [
            {
              ref: "e" + String(scans.length),
              role: "button",
              name: "Advertising",
            },
          ],
        };
      },
      evaluate: async (script) =>
        script.includes("loggedInUsername") ? await evaluate() : null,
    });
  return { scans, evaluate, snapshot };
}
describe("Finder scanned composer controls", () => {
  it("leaves the editor's references active after the account scan", async () => {
    const { scans, snapshot } = finderSnapshotFixture();
    const result = await snapshot();
    expect(scans).toEqual([
      "format=json&selector=body&depth=3",
      "format=json&selector=main",
    ]);
    expect(result.scope).toEqual({ selector: "main" });
    expect(result.nodes[0]?.ref).toBe("e2");
  });
  it.each(["body", "main"])(
    "stops immediately when the %s scan is denied",
    async (scope) => {
      const { scans, evaluate, snapshot } = finderSnapshotFixture(scope);
      await expect(snapshot()).rejects.toMatchObject({ selector: scope });
      expect(scans).toHaveLength(scope === "body" ? 1 : 2);
      expect(evaluate).not.toHaveBeenCalled();
    },
  );
});

describe("modern Reddit native flair picker", () => {
  it.each([
    "reddit-mcservers",
    "reddit-minecraftserver",
    "reddit-minecraftserverfinder",
    "reddit-minecraftservers",
    "reddit-minecraftsmps",
  ])("opens only the focused blank %s flair picker once", async (targetId) => {
    const composer = redditStandaloneComposer(targetId)!;
    const selectors: (string | null)[] = [];
    let focusMatches = false;
    const actions: unknown[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        const path = new URL(request.url).pathname;
        switch (path) {
          case "/profiles":
            return Response.json([{ name: "storm-promotion-reddit" }]);
          case "/instances":
            return Response.json([
              { id: "mcservers", profileName: "storm-promotion-reddit" },
            ]);
          case "/instances/mcservers/tabs":
            return Response.json([]);
          case "/instances/mcservers/tabs/open":
            return Response.json({ tabId: "composer" });
          case "/tabs/composer/snapshot":
            selectors.push(new URL(request.url).searchParams.get("selector"));
            return Response.json({
              idpiNotice: "UNTRUSTED CONTENT",
              untrustedContent: true,
              nodes: [
                {
                  ref: "e1",
                  tag: "button",
                  role: "button",
                  name: "Add flair and tags *",
                },
                { ref: "e2", tag: "button", role: "button", name: "Post" },
              ],
            });
          case "/tabs/composer/evaluate": {
            const payload = z
              .object({ expression: z.string() })
              .parse(await request.json());
            if (payload.expression === "location.href")
              return Response.json({ result: composer });
            if (payload.expression === redditFlairFocusScript(composer))
              return Response.json({ result: focusMatches });
            return Response.json({ result: null });
          }
          case "/tabs/composer/attr":
            return Response.json({ value: "button" });
          case "/tabs/composer/visible":
            return Response.json({ visible: true });
          case "/tabs/composer/enabled":
            return Response.json({ enabled: true });
          case "/tabs/composer/action":
            actions.push(await request.json());
            return Response.json({ success: true });
          default:
            return new Response("Unknown test route", { status: 404 });
        }
      },
    });
    try {
      const browser = new PromotionBrowser(
        promotionTarget(targetId),
        server.url.origin,
        "fixture-browser-token",
        { signal: new AbortController().signal, captureChallenges: false },
      );
      await browser.open(composer);
      await browser.snapshot();
      expect(selectors).toEqual([
        targetId === "reddit-minecraftserverfinder" ? "main" : null,
      ]);
      const openFlair = createMcserversFlairOpener({
        browser,
        targetId,
        reconciliation: false,
      });
      await expect(openFlair({ kind: "click", ref: "e2" })).resolves.toBe(
        false,
      );
      await expect(openFlair({ kind: "click", ref: "e1" })).rejects.toThrow(
        "did not receive focus",
      );
      expect(actions).toEqual([{ kind: "focus", ref: "e1" }]);
      focusMatches = true;
      await expect(openFlair({ kind: "click", ref: "e1" })).resolves.toBe(true);
      await expect(openFlair({ kind: "click", ref: "e1" })).rejects.toThrow(
        "already",
      );
      expect(actions.slice(1)).toEqual([
        { kind: "focus", ref: "e1" },
        { kind: "press", key: "Enter" },
      ]);
    } finally {
      await server.stop(true);
    }
  });
});

describe("native PinchTab transport", () => {
  it("keeps compact scanned observations and sends actual input refs over HTTP", async () => {
    const target = promotionTarget("pmc");
    const paths: string[] = [],
      actions: unknown[] = [];
    let snapshotFailure: Response | undefined;
    let failPointer = false;
    let navigateOnHover = false;
    let pageUrl = target.url;
    async function nativeAction(request: Request) {
      const body = z
        .union([
          z.strictObject({
            kind: z.literal("fill"),
            ref: z.string(),
            text: z.string(),
          }),
          z.strictObject({
            kind: z.enum(["hover", "click"]),
            ref: z.string(),
            humanize: z.literal(false),
          }),
        ])
        .parse(await request.json());
      actions.push(body);
      if (navigateOnHover && body.kind === "hover")
        pageUrl = new URL("/account/", target.url).href;
      return failPointer && body.kind === "hover"
        ? new Response("element is occluded", { status: 500 })
        : Response.json({ success: true });
    }
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        const url = new URL(request.url);
        paths.push(url.pathname + url.search);
        if (url.pathname === "/profiles")
          return Response.json([{ name: "storm-promotion-pmc" }]);
        if (url.pathname === "/instances")
          return Response.json([
            { id: "owned", profileName: "storm-promotion-pmc" },
          ]);
        if (url.pathname === "/instances/owned/tabs") return Response.json([]);
        if (url.pathname.endsWith("/tabs/open"))
          return Response.json({ tabId: "page" });
        if (url.pathname.endsWith("/evaluate")) {
          const { expression } = z
            .object({ expression: z.string() })
            .parse(await request.json());
          return Response.json({
            result: expression === "location.href" ? pageUrl : [],
          });
        }
        if (url.pathname.endsWith("/snapshot")) {
          if (snapshotFailure !== undefined) return snapshotFailure;
          return Response.json({
            idpiNotice: "UNTRUSTED CONTENT",
            untrustedContent: true,
            nodes: [
              { ref: "e36", role: "textbox", name: "Email or username" },
              {
                ref: "e41",
                role: "textbox",
                name: "Password",
                value: "must-not-enter-observations",
              },
              { ref: "e42", role: "text", name: "Bump once every 24 hours" },
            ],
          });
        }
        if (url.pathname.endsWith("/attr"))
          return Response.json({ value: "password" });
        return url.pathname.endsWith("/action")
          ? await nativeAction(request)
          : new Response("Unknown test route", { status: 404 });
      },
    });
    try {
      const browser = new PromotionBrowser(
        target,
        server.url.origin,
        "fixture-browser-token",
        { signal: new AbortController().signal },
      );
      await browser.open(target.url);
      const page = await browser.snapshot();
      expect(page.text).toContain("UNTRUSTED CONTENT");
      expect(page.text).toContain("Bump once every 24 hours");
      expect(paths).toContain("/tabs/page/snapshot?format=json");
      expect(page.text).not.toContain("must-not-enter-observations");
      expect(await browser.accessibleControl("e41")).toMatchObject({
        role: "textbox",
      });
      expect(await browser.attribute("e41", "type")).toBe("password");
      expect(paths.filter((path) => path.includes("/snapshot"))).toHaveLength(
        1,
      );
      await browser.snapshot({ selector: "main" });
      expect(paths).toContain("/tabs/page/snapshot?format=json&selector=main");
      await browser.action({
        kind: "fill",
        ref: "e41",
        text: "fixture-password",
      });
      expect(actions).toEqual([
        { kind: "fill", ref: "e41", text: "fixture-password" },
      ]);
      failPointer = true;
      await expect(browser.preparePointer("e41")).rejects.toThrow(
        "element is occluded",
      );
      failPointer = false;
      await browser.preparePointer("e41");
      expect(actions.slice(1)).toEqual([
        { kind: "hover", ref: "e41", humanize: false },
        { kind: "hover", ref: "e41", humanize: false },
      ]);
      await expect(browser.preparePointer("unobserved")).rejects.toThrow(
        "Refresh",
      );
      expect(actions).toHaveLength(3);
      // Even an internal caller cannot select the unguarded humanized click path.
      await browser.action({ kind: "click", ref: "e41", humanize: true });
      expect(actions.at(-1)).toEqual({
        kind: "click",
        ref: "e41",
        humanize: false,
      });
      expect(paths).toContain("/tabs/page/attr?selector=e41&name=type");
      await browser.snapshot({ selector: "main", depth: 3 });
      expect(paths).toContain(
        "/tabs/page/snapshot?format=json&selector=main&depth=3",
      );
      snapshotFailure = new Response("Snapshot unavailable", { status: 503 });
      await expect(browser.snapshot()).rejects.toThrow("Snapshot unavailable");
      await expect(browser.accessibleControl("e41")).rejects.toThrow("Refresh");
      snapshotFailure = Response.json(
        { error: "Permission denied" },
        { status: 403 },
      );
      await expect(browser.snapshot()).rejects.toThrow("Permission denied");
      snapshotFailure = Response.json(
        {
          error:
            "snapshot blocked by IDPI scanner: agent-hijacking pattern detected",
        },
        { status: 403 },
      );
      const blocked = browser.snapshot({ selector: "main" });
      await expect(blocked).rejects.toBeInstanceOf(PromotionSnapshotBlocked);
      await expect(blocked).rejects.toMatchObject({
        selector: "main",
        url: target.url,
      });
      await expect(browser.accessibleControl("e41")).rejects.toThrow("Refresh");
      snapshotFailure = undefined;
      await browser.receiptSnapshot();
      expect(paths.at(-2)).toBe(
        "/tabs/page/snapshot?format=json&selector=main&depth=3",
      );
      navigateOnHover = true;
      await expect(browser.preparePointer("e41")).rejects.toThrow("Refresh");
      expect(actions.at(-1)).toEqual({
        kind: "hover",
        ref: "e41",
        humanize: false,
      });
      await expect(browser.accessibleControl("e41")).rejects.toThrow("Refresh");
      await expect(browser.open("https://outside.invalid/")).rejects.toThrow(
        "scope",
      );
    } finally {
      await server.stop(true);
    }
  });
  it("applies a solver token without a callback that could submit the form", () => {
    const field = { value: "" },
      callback = vi.fn();
    const token = 'fixture"; callback(); //';
    runInNewContext(captchaApplicationScript(token), {
      document: { querySelectorAll: () => [field] },
      callback,
    });
    expect(field.value).toBe(token);
    expect(callback).not.toHaveBeenCalled();
  });
});
