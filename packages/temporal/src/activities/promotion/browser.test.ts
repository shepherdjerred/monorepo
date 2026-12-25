import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod/v4";
import {
  browserSessionFixtureRoute,
  fixtureActionResult,
  fixtureConnection,
  fixtureScan,
} from "./access/browser-test-support.ts";
import { PromotionBrowserHttpError } from "./access/browser-http-error.ts";
import {
  PromotionSnapshotBlocked,
  readPromotionBrowserSnapshot,
} from "./access/browser-snapshot.ts";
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
              code: "idpi_blocked",
              retryable: false,
            }),
          );
        return {
          ...fixtureScan,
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
      "mode=accessibility&selector=body&depth=3",
      "mode=accessibility&selector=main",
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

const NativeActionSchema = z.union([
  z.strictObject({
    kind: z.literal("fill"),
    ref: z.string(),
    text: z.string(),
    checked: z.literal(true),
    humanize: z.literal(false),
  }),
  z.strictObject({
    kind: z.enum(["hover", "click"]),
    ref: z.string(),
    checked: z.literal(true),
    humanize: z.literal(false),
  }),
]);

describe("browser service transport", () => {
  it("keeps compact scanned observations and sends actual input refs over HTTP", async () => {
    const target = promotionTarget("pmc");
    const paths: string[] = [],
      actions: unknown[] = [];
    let snapshotFailure: Response | undefined;
    let failPointer = false;
    let navigateOnHover = false;
    let pageUrl = target.url;
    async function nativeAction(request: Request) {
      const body = NativeActionSchema.parse(await request.json());
      actions.push(body);
      if (navigateOnHover && body.kind === "hover")
        pageUrl = new URL("/account/", target.url).href;
      return failPointer && body.kind === "hover"
        ? Response.json(
            {
              error: "action hover: element is occluded: top=div",
              code: "element_occluded",
              retryable: true,
              dispatched: false,
            },
            { status: 422 },
          )
        : Response.json(fixtureActionResult);
    }
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        const url = new URL(request.url);
        paths.push(url.pathname + url.search);
        const session = browserSessionFixtureRoute(url.pathname, target);
        if (session !== undefined) return session;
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
            ...fixtureScan,
            omittedFrames: 2,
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
      const browser = new PromotionBrowser(target, fixtureConnection(server), {
        signal: new AbortController().signal,
      });
      await browser.open(target.url);
      const page = await browser.snapshot();
      expect(page.text).toContain("UNTRUSTED CONTENT");
      expect(page.text).toContain("Bump once every 24 hours");
      expect(page.text).toContain('"omittedFrames":2');
      expect(paths).toContain("/v1/tabs/page/snapshot?mode=accessibility");
      expect(page.text).not.toContain("must-not-enter-observations");
      expect(await browser.accessibleControl("e41")).toMatchObject({
        role: "textbox",
      });
      expect(await browser.attribute("e41", "type")).toBe("password");
      expect(paths.filter((path) => path.includes("/snapshot"))).toHaveLength(
        1,
      );
      await browser.snapshot({ selector: "main" });
      expect(paths).toContain(
        "/v1/tabs/page/snapshot?mode=accessibility&selector=main",
      );
      await browser.action({
        kind: "fill",
        ref: "e41",
        text: "fixture-password",
      });
      expect(actions).toEqual([
        {
          kind: "fill",
          ref: "e41",
          text: "fixture-password",
          checked: true,
          humanize: false,
        },
      ]);
      failPointer = true;
      await expect(browser.preparePointer("e41")).rejects.toThrow(
        "element is occluded",
      );
      failPointer = false;
      await browser.preparePointer("e41");
      expect(actions.slice(1)).toEqual([
        { kind: "hover", ref: "e41", checked: true, humanize: false },
        { kind: "hover", ref: "e41", checked: true, humanize: false },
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
        checked: true,
        humanize: false,
      });
      expect(paths).toContain(
        "/v1/tabs/page/attr?selector=e41&name=type&checked=true",
      );
      await browser.snapshot({ selector: "main", depth: 3 });
      expect(paths).toContain(
        "/v1/tabs/page/snapshot?mode=accessibility&selector=main&depth=3",
      );
      snapshotFailure = new Response("Snapshot unavailable", { status: 503 });
      await expect(browser.snapshot()).rejects.toThrow("Snapshot unavailable");
      await expect(browser.accessibleControl("e41")).rejects.toThrow("Refresh");
      snapshotFailure = Response.json(
        { error: "Permission denied", code: "forbidden", retryable: false },
        { status: 403 },
      );
      await expect(browser.snapshot()).rejects.toThrow("Permission denied");
      snapshotFailure = Response.json(
        {
          error:
            "snapshot blocked by IDPI scanner: agent-hijacking pattern detected",
          code: "idpi_blocked",
          retryable: false,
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
        "/v1/tabs/page/snapshot?mode=accessibility&selector=main&depth=3",
      );
      navigateOnHover = true;
      await expect(browser.preparePointer("e41")).rejects.toThrow("Refresh");
      expect(actions.at(-1)).toEqual({
        kind: "hover",
        ref: "e41",
        checked: true,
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
