import { expect, it, vi } from "vitest";
import { PromotionBrowser } from "#activities/promotion/browser.ts";
import { promotionTarget } from "#activities/promotion/manifest.ts";
import { RedditBrowserReadError } from "#activities/promotion/reddit-discovery/browser-reader.ts";
import type { PromotionBrowserOptions } from "./browser-profile.ts";
import {
  browserSessionFixtureRoute,
  fixtureActionResult,
  fixtureConnection,
  fixtureScan,
} from "./browser-test-support.ts";

type Route = (path: string, body: unknown) => Response | undefined;

/** A browser on a fake service; `route` answers before the ordinary routes. */
async function withBrowser(
  options: {
    targetId?: string;
    route?: Route;
    browser?: Partial<PromotionBrowserOptions>;
  },
  check: (fixture: {
    browser: PromotionBrowser;
    url: string;
    calls: { path: string; body: unknown }[];
  }) => Promise<void>,
) {
  const target = promotionTarget(options.targetId ?? "pmc");
  const calls: { path: string; body: unknown }[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const path = new URL(request.url).pathname;
      const body: unknown =
        request.method === "POST" ? await request.json() : null;
      calls.push({ path, body });
      const handled =
        options.route?.(path, body) ?? browserSessionFixtureRoute(path, target);
      if (handled !== undefined) return handled;
      if (path.endsWith("/evaluate"))
        return Response.json({
          result:
            JSON.stringify(body) === '{"expression":"location.href"}'
              ? target.url
              : [],
        });
      if (path.endsWith("/navigate")) return Response.json({ id: "page" });
      return path.endsWith("/close")
        ? Response.json({ closed: true, kept: false })
        : new Response("Unexpected route", { status: 500 });
    },
  });
  try {
    await check({
      browser: new PromotionBrowser(target, fixtureConnection(server), {
        signal: new AbortController().signal,
        ...options.browser,
      }),
      url: target.url,
      calls,
    });
  } finally {
    await server.stop(true);
  }
}

it("retains the owned tab for inspection and cleanup after navigation fails", async () => {
  await withBrowser(
    {
      route: (path) => {
        if (path === "/v1/tabs/page/navigate")
          return new Response("Navigation timed out", { status: 504 });
        return path === "/v1/tabs/page/snapshot"
          ? Response.json({
              ...fixtureScan,
              nodes: [{ ref: "e1", role: "heading", name: "Just a moment..." }],
            })
          : undefined;
      },
    },
    async ({ browser, url, calls }) => {
      await browser.open(url);
      await expect(browser.open(url)).rejects.toThrow("Navigation timed out");
      const page = await browser.snapshot();
      expect(page.text).toContain("Just a moment...");
      await browser.close();
      expect(calls.at(-1)).toEqual({
        path: "/v1/tabs/page/close",
        body: { keepLastHeadedPage: true },
      });
    },
  );
});

it.each([
  { targetId: "pmc", kept: true, parked: true },
  { targetId: "pmc", kept: false, parked: false },
  // A signed-in Reddit page stays as it is for the next run or the operator.
  { targetId: "reddit-minecraftserver", kept: true, parked: false },
])(
  "leaves a usable landing page when the service keeps the last tab: %j",
  async ({ targetId, kept, parked }) => {
    await withBrowser(
      {
        targetId,
        browser: { captureChallenges: false },
        route: (path) =>
          path.endsWith("/close")
            ? Response.json({ closed: !kept, kept })
            : undefined,
      },
      async ({ browser, url, calls }) => {
        await browser.open(url);
        await browser.close();
        expect(calls.at(-1)).toEqual(
          parked
            ? { path: "/v1/tabs/page/navigate", body: { url } }
            : {
                path: "/v1/tabs/page/close",
                body: { keepLastHeadedPage: true },
              },
        );
      },
    );
  },
);

it.each([
  { popup: "open", gone: false },
  { popup: "already closed by its page", gone: true },
])("closes the tabs its own actions opened: $popup", async ({ gone }) => {
  await withBrowser(
    {
      route: (path) => {
        if (gone && path === "/v1/tabs/popup/close")
          return Response.json(
            { error: "fixture", code: "not_found" },
            { status: 404 },
          );
        return path.endsWith("/action")
          ? Response.json({ ...fixtureActionResult, openedTabIds: ["popup"] })
          : undefined;
      },
    },
    async ({ browser, url, calls }) => {
      await browser.open(url);
      await browser.action({ kind: "click", ref: "e1" });
      await browser.close();
      expect(
        calls.map(({ path }) => path).filter((path) => path.endsWith("/close")),
      ).toEqual(["/v1/tabs/popup/close", "/v1/tabs/page/close"]);
    },
  );
});

it.each(["open", "navigate"])(
  "stops the Reddit account when the site answers 429 on %s",
  async (step) => {
    const failure = vi.fn(() => Promise.resolve());
    let limited = step === "open";
    await withBrowser(
      {
        targetId: "reddit-minecraftserver",
        browser: {
          redditAccount: { failure, success: () => Promise.resolve() },
        },
        route: (path) =>
          limited && (path.endsWith("/open") || path.endsWith("/navigate"))
            ? Response.json({ id: "page", httpStatus: 429, retryAfter: "120" })
            : undefined,
      },
      async ({ browser, url, calls }) => {
        if (step === "navigate") {
          await browser.open(url);
          limited = true;
        }
        await expect(browser.open(url)).rejects.toBeInstanceOf(
          RedditBrowserReadError,
        );
        expect(failure).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            kind: "rate-limit",
            retryAt: expect.any(String),
          }),
        );
        // After that this browser can only close its own tab.
        const before = calls.length;
        await expect(browser.currentUrl()).rejects.toThrow("stopped");
        expect(calls).toHaveLength(before);
        await browser.close();
        expect(calls.at(-1)?.path).toBe("/v1/tabs/page/close");
      },
    );
  },
);

it("reports a 429 page outside a Reddit account as an error", async () => {
  await withBrowser(
    {
      route: (path) =>
        path.endsWith("/open")
          ? Response.json({ id: "page", httpStatus: 429 })
          : undefined,
    },
    async ({ browser, url, calls }) => {
      await expect(browser.open(url)).rejects.toMatchObject({ status: 429 });
      await browser.close();
      expect(calls.at(-1)?.path).toBe("/v1/tabs/page/close");
    },
  );
});

it("starts the profile with explicit choices and never retries an action", async () => {
  await withBrowser(
    {
      route: (path) =>
        path.endsWith("/action")
          ? new Response("Connection lost", { status: 502 })
          : undefined,
    },
    async ({ browser, url, calls }) => {
      await browser.open(url);
      expect(calls.slice(0, 2)).toEqual([
        {
          path: "/v1/profiles",
          body: { name: "storm-promotion-pmc", exclusive: false },
        },
        {
          path: "/v1/profiles/storm-promotion-pmc/start",
          body: { headed: false, extensions: true, humanize: false },
        },
      ]);
      const failed = browser.action({ kind: "click", ref: "e1" });
      await expect(failed).rejects.toMatchObject({ refusedBeforeInput: false });
      expect(calls.filter(({ path }) => path.endsWith("/action"))).toHaveLength(
        1,
      );
    },
  );
});

it("trusts a server error status only until the browser acts", async () => {
  const failure = vi.fn(() => Promise.resolve());
  await withBrowser(
    {
      targetId: "reddit-minecraftserver",
      browser: { redditAccount: { failure, success: () => Promise.resolve() } },
      route: (path, body) => {
        if (path.endsWith("/open"))
          return Response.json({ id: "page", httpStatus: 504 });
        if (path.endsWith("/action")) return Response.json(fixtureActionResult);
        if (path.endsWith("/snapshot"))
          return Response.json({ ...fixtureScan, nodes: [] });
        return JSON.stringify(body)?.includes("loggedInUsername")
          ? Response.json({
              result: {
                oldReddit: true,
                loggedInUsername: null,
                challenge: false,
                rateLimited: false,
                retryAfterSeconds: null,
              },
            })
          : undefined;
      },
    },
    async ({ browser, url }) => {
      await browser.open(url);
      await expect(browser.snapshot()).rejects.toMatchObject({ kind: "page" });
      expect(failure).not.toHaveBeenCalled();
      // The page after an action may be another one, so its status is unknown.
      await browser.action({ kind: "scroll", scrollY: 10 });
      await expect(browser.snapshot()).rejects.toMatchObject({
        kind: "identity",
      });
      expect(failure).toHaveBeenCalledOnce();
      await browser.close();
    },
  );
});

const REPLACED = {
  error: "evaluate: the page navigated while the script ran",
  code: "page_replaced",
  retryable: false,
};

it("reads the address again when a reload interrupts it, without repeating the action", async () => {
  let interruptions = 0;
  let acted = false;
  await withBrowser(
    {
      route: (path) => {
        if (path.endsWith("/action")) {
          acted = true;
          return Response.json(fixtureActionResult);
        }
        if (acted && path.endsWith("/evaluate") && interruptions < 2) {
          interruptions += 1;
          return Response.json(REPLACED, { status: 409 });
        }
        return;
      },
    },
    async ({ browser, url, calls }) => {
      await browser.open(url);
      await browser.action({ kind: "click", selector: "#save" });
      expect(interruptions).toBe(2);
      expect(calls.filter(({ path }) => path.endsWith("/action"))).toHaveLength(
        1,
      );
    },
  );
});

it("never repeats another script that a reload interrupted", async () => {
  await withBrowser(
    {
      route: (path, body) =>
        path.endsWith("/evaluate") &&
        JSON.stringify(body) !== '{"expression":"location.href"}'
          ? Response.json(REPLACED, { status: 409 })
          : undefined,
    },
    async ({ browser, url, calls }) => {
      await browser.open(url);
      await expect(
        browser.redditReader().evaluate("paste()"),
      ).rejects.toMatchObject({ code: "page_replaced" });
      expect(
        calls.filter(
          ({ body }) => JSON.stringify(body) === '{"expression":"paste()"}',
        ),
      ).toHaveLength(1);
    },
  );
});

it("saves what a failed page shows, and survives a service that cannot", async () => {
  const report = vi.fn<Route>(() => Response.json({ reportId: "rpt_1" }));
  await withBrowser(
    {
      route: (path, body) =>
        path.endsWith("/report") ? report(path, body) : undefined,
    },
    async ({ browser, url }) => {
      expect(await browser.reportFailure("nothing is open")).toBeNull();
      expect(report).not.toHaveBeenCalled();
      await browser.open(url);
      expect(await browser.reportFailure("human check")).toBe("rpt_1");
      expect(report).toHaveBeenCalledWith("/v1/tabs/page/report", {
        reason: "pmc: human check",
      });
      report.mockReturnValueOnce(new Response("no", { status: 404 }));
      expect(await browser.reportFailure("old service")).toBeNull();
    },
  );
});
