import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod/v4";
import type { PromotionBrowser } from "#activities/promotion/browser.ts";
import { PromotionSnapshotBlocked } from "#activities/promotion/access/browser-snapshot.ts";
import {
  isMissingElement,
  PromotionBrowserHttpError,
} from "#activities/promotion/access/browser-http-error.ts";
import { writeRedditPostBody } from "#activities/promotion/access/reddit-editor.ts";
import { capturePublicRedditReceipt } from "#activities/promotion/publication/public-receipt.ts";
import { promotionTarget } from "#activities/promotion/manifest.ts";
import {
  type PromotionService,
  startPromotionService,
  withPromotionBrowser,
} from "./promotion-harness.ts";

const SITE = "https://www.planetminecraft.com/server";
const ObservationSchema = z.object({
  snapshot: z.object({
    nodes: z.array(z.object({ ref: z.string(), name: z.string().optional() })),
  }),
});
let service: PromotionService;

beforeAll(async () => {
  service = await startPromotionService();
}, 60_000);
afterEach(() => {
  service.hooks.afterCall = null;
  service.calls.length = 0;
});
afterAll(async () => {
  await service.stop();
}, 60_000);

/** The reference of a named control in a fresh snapshot. */
async function control(browser: PromotionBrowser, name: string) {
  const page = await browser.snapshot();
  const node = ObservationSchema.parse(
    JSON.parse(page.text),
  ).snapshot.nodes.find((item) => item.name === name);
  if (node === undefined) throw new Error(`No control named ${name}`);
  return node.ref;
}

async function pageText(browser: PromotionBrowser) {
  const page = await browser.snapshot();
  return page.text;
}

async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (error instanceof PromotionBrowserHttpError) return error;
    throw error;
  }
  throw new Error("Expected the browser to refuse");
}

const actions = () =>
  service.calls.filter(({ path }) => path.endsWith("/action"));

/** The anonymous profile that this test used. */
const created = () => {
  const name = service.calls
    .map(({ path }) => /^\/v1\/profiles\/(storm-public-[^/]+)/.exec(path)?.[1])
    .find((item) => item !== undefined);
  if (name === undefined) throw new Error("No anonymous profile was used");
  return name;
};

describe("pages", () => {
  it("reads a listing, clicks once, and leaves no tab behind", async () => {
    await withPromotionBrowser(service, {}, async (browser) => {
      await browser.open(`${SITE}/listing`);
      const ref = await control(browser, "Bump Submission");
      expect(await browser.controlState(ref)).toEqual({
        rendered: true,
        onScreen: true,
        enabled: true,
      });
      expect(await browser.action({ kind: "click", ref })).toMatchObject({
        success: true,
        navigated: false,
        openedTabIds: [],
      });
      const after = await browser.snapshot();
      expect(after.text).toContain("bumped;");
      expect(after.text).not.toContain("bumped;bumped;");
      const image = await browser.screenshot();
      expect(Buffer.from(image.subarray(1, 4)).toString()).toBe("PNG");
    });
    expect(await service.openTabs()).toEqual([]);
  });

  it("reads image and text of one document for a paired receipt", async () => {
    await withPromotionBrowser(service, {}, async (browser) => {
      await browser.open(`${SITE}/saved`);
      const receipt = await browser.pairedReceipt();
      expect(receipt.url).toBe(`${SITE}/saved`);
      expect(receipt.text).toContain("Listing saved");
      expect(receipt.omittedFrames).toBe(0);
    });
  });

  it("marks a page whose open dialog hid the rest", async () => {
    await withPromotionBrowser(service, {}, async (browser) => {
      await browser.open(`${SITE}/dialog`);
      const page = await browser.snapshot();
      expect(page.text).toContain('"dialogScoped":true');
      expect(page.text).not.toContain("Behind");
    });
  });

  it("stops on content the scanner refuses", async () => {
    await withPromotionBrowser(service, {}, async (browser) => {
      await browser.open(`${SITE}/injected`);
      await expect(browser.snapshot()).rejects.toBeInstanceOf(
        PromotionSnapshotBlocked,
      );
    });
  });

  it("reports the site's own rate limit and still closes the tab", async () => {
    await withPromotionBrowser(service, {}, async (browser) => {
      const error = await refusal(browser.open(`${SITE}/limited`));
      expect(error.status).toBe(429);
    });
    expect(await service.openTabs()).toEqual([]);
  });

  it("reads the address of a page that is being reloaded", async () => {
    await withPromotionBrowser(service, {}, async (browser) => {
      await browser.open(`${SITE}/saved`);
      const script = "(location.reload(), new Promise(() => {}))";
      const error = await refusal(browser.redditReader().evaluate(script));
      expect(error.code).toBe("page_replaced");
      // The same reload interrupts the next read too.
      expect(await browser.currentUrl()).toBe(`${SITE}/saved`);
    });
  });

  it("recognises an element that is absent", async () => {
    await withPromotionBrowser(service, {}, async (browser) => {
      await browser.open(`${SITE}/saved`);
      const error = await refusal(browser.attribute("#absent", "id"));
      expect(isMissingElement(error)).toBe(true);
    });
  });
});

describe("a signed-in Reddit page without an account header", () => {
  it.each([
    { page: "new", status: 504, kind: "page", held: [] },
    { page: "top", status: 503, kind: "challenge", held: ["challenge"] },
    { page: "hot", status: 200, kind: "identity", held: ["logged-out"] },
  ])(
    "answered with HTTP $status is a $kind failure",
    async ({ page, kind, held }) => {
      const failures: string[] = [];
      await withPromotionBrowser(
        service,
        {
          targetId: "reddit-mcservers",
          redditAccount: {
            failure: (failure) => {
              failures.push(failure.kind);
              return Promise.resolve();
            },
            success: () => Promise.resolve(),
          },
        },
        async (browser) => {
          await browser.open(`https://old.reddit.com/r/mcservers/${page}/`);
          await expect(browser.snapshot()).rejects.toMatchObject({ kind });
        },
      );
      expect(failures).toEqual(held);
    },
  );
});

describe("Reddit's post body", () => {
  const submit = "https://www.reddit.com/r/mcservers/submit";
  const copy = "# The Storm\n\nCome **play** & build <3\n\n- Survival\n- Towns";

  it("is replaced as formatted text and read back", async () => {
    await withPromotionBrowser(
      service,
      { targetId: "reddit-mcservers" },
      async (browser) => {
        await browser.open(submit);
        await control(browser, "Post body text field");
        const { text } = await writeRedditPostBody(
          browser.redditReader(),
          copy,
        );
        expect(text).toContain("Come play & build <3");
        expect(text).not.toContain("Old text");
        expect(text).not.toContain("**");
      },
    );
  });

  it("is an error when the editor does not take it", async () => {
    await withPromotionBrowser(
      service,
      { targetId: "reddit-mcservers" },
      async (browser) => {
        await browser.open(`${submit}?stuck`);
        await expect(
          writeRedditPostBody(browser.redditReader(), copy),
        ).rejects.toThrow("Nothing was posted");
      },
    );
  });
});

describe("what an action did", () => {
  it("proves that a covered control got no input", async () => {
    await withPromotionBrowser(service, {}, async (browser) => {
      await browser.open(`${SITE}/listing`);
      const ref = await control(browser, "Covered");
      const error = await refusal(browser.action({ kind: "click", ref }));
      expect(error).toMatchObject({
        code: "element_occluded",
        refusedBeforeInput: true,
      });
      expect(await pageText(browser)).not.toContain("covered;");
    });
  });

  it("allows a declared navigation", async () => {
    await withPromotionBrowser(service, {}, async (browser) => {
      await browser.open(`${SITE}/listing`);
      const ref = await control(browser, "Saved page");
      const result = await browser.action({
        kind: "click",
        ref,
        waitNav: true,
      });
      expect(result.navigated).toBe(true);
      expect(await browser.currentUrl()).toBe(`${SITE}/saved`);
      // References of the page it left are gone.
      await expect(browser.accessibleControl(ref)).rejects.toThrow("Refresh");
    });
  });

  it.each([
    { name: "Save", code: "navigation_changed" },
    { name: "Confirm bump", code: "dialog_dismissed" },
  ])("treats $code as possibly sent, once", async ({ name, code }) => {
    await withPromotionBrowser(service, {}, async (browser) => {
      await browser.open(`${SITE}/listing`);
      const ref = await control(browser, name);
      const error = await refusal(browser.action({ kind: "click", ref }));
      expect(error).toMatchObject({ code, refusedBeforeInput: false });
      expect(actions()).toHaveLength(1);
    });
  });

  it("reports a popup and closes it", async () => {
    await withPromotionBrowser(service, {}, async (browser) => {
      await browser.open(`${SITE}/listing`);
      const ref = await control(browser, "Vote");
      const result = await browser.action({ kind: "click", ref });
      expect(result.openedTabIds).toHaveLength(1);
      expect(await service.openTabs()).toHaveLength(2);
    });
    expect(await service.openTabs()).toEqual([]);
  });
});

describe("an interstitial that renders at once", () => {
  it.each(["first page", "later page"])(
    "is captured and answered on the %s",
    async (when) => {
      await withPromotionBrowser(service, {}, async (browser) => {
        if (when === "later page") await browser.open(`${SITE}/saved`);
        await browser.open(`${SITE}/challenge`);
        expect(await pageText(browser)).toContain("Widget 0xfixture");
        expect(await browser.challenge()).toEqual({
          type: "TurnstileTaskProxyless",
          websiteKey: "0xfixture",
          websiteURL: `${SITE}/challenge`,
          action: "managed",
          cData: "fixture-data",
          chlPageData: "fixture-page",
        });
        await browser.applyChallenge("fixture-token");
        await expect.poll(() => browser.currentUrl()).toBe(`${SITE}/saved`);
      });
    },
  );

  it("is not captured where the caller asked for no capture", async () => {
    await withPromotionBrowser(
      service,
      { captureChallenges: false },
      async (browser) => {
        await browser.open(`${SITE}/challenge`);
        const error = await refusal(browser.challenge());
        expect(error.message).toContain("CAPTCHA parameters unavailable");
      },
    );
  });
});

describe("anonymous profiles", () => {
  const url = "https://www.reddit.com/r/mcservers/comments/fixture/the_storm/";
  it("are created, used, and deleted", async () => {
    await withPromotionBrowser(
      service,
      { targetId: "reddit-mcservers", temporaryProfile: true },
      async (browser) => {
        await browser.open(url);
        expect(await service.profile(created())).toBe(200);
        const page = await browser.snapshot();
        expect(page.text).toContain("The Storm receipt");
      },
    );
    expect(service.calls.slice(-2)).toEqual([
      expect.objectContaining({ method: "DELETE", status: 200 }),
      expect.objectContaining({ method: "GET", status: 404 }),
    ]);
    expect(await service.profile(created())).toBe(404);
  });

  it("are deleted after cancellation", async () => {
    const controller = new AbortController();
    await withPromotionBrowser(
      service,
      {
        targetId: "reddit-mcservers",
        temporaryProfile: true,
        signal: controller.signal,
      },
      async (browser) => {
        await browser.open(url);
        controller.abort(new Error("Fixture cancellation"));
        await expect(browser.snapshot()).rejects.toThrow(
          "Fixture cancellation",
        );
      },
    );
    expect(await service.profile(created())).toBe(404);
  });

  it("are read back and deleted when the reply to creation is lost", async () => {
    service.hooks.afterCall = ({ method, path }) =>
      method === "POST" && path === "/v1/profiles"
        ? new Response("Reply lost", { status: 503 })
        : undefined;
    await expect(
      capturePublicRedditReceipt({
        target: promotionTarget("reddit-mcservers"),
        url,
        ...service.connection,
        signal: AbortSignal.timeout(30_000),
        expectedQuote: "The Storm receipt",
        saveEvidence: () => Promise.reject(new Error("Nothing to save")),
      }),
    ).rejects.toThrow("Reply lost");
    expect(service.calls).toContainEqual({
      method: "DELETE",
      path: `/v1/profiles/${created()}`,
      status: 200,
    });
    expect(await service.profile(created())).toBe(404);
  });
});
