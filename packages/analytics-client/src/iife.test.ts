import { describe, expect, it } from "vitest";
import {
  initAnalyticsFromScript,
  type ScriptElementLike,
  type SjAnalyticsGlobal,
} from "./iife.ts";
import { buildDataset, createFakeBrowserEnv } from "./test-browser-env.ts";

function createScriptTag(attrs: Record<string, string>): ScriptElementLike {
  return {
    dataset: buildDataset(attrs),
    getAttribute: (name: string) =>
      Object.hasOwn(attrs, name) ? (attrs[name] ?? null) : null,
  };
}

describe("initAnalyticsFromScript (IIFE entrypoint)", () => {
  it("initializes from script data-* attributes, attaches page_key, and exposes window.sjAnalytics", async () => {
    const browser = createFakeBrowserEnv({
      href: "https://public.ts-mc.net/welcome",
      dataset: { pageKey: "summer-event" },
    });

    const script = createScriptTag({
      "data-site": "landing-pages",
      "data-token": "public-token-abc",
      "data-ingest": "https://analytics.sjer.red",
      "data-allowed-hosts": "public.ts-mc.net, ts-mc.net",
      "data-spa": "true",
      "data-friction": "true",
      "data-page-key-attr": "pageKey",
    });

    const client = initAnalyticsFromScript(script, browser.env);
    expect(client).toBeDefined();

    const exposed: SjAnalyticsGlobal = Reflect.get(
      browser.fakeWin,
      "sjAnalytics",
    );
    expect(typeof exposed.capture).toBe("function");
    expect(typeof exposed.identify).toBe("function");
    expect(typeof exposed.reset).toBe("function");
    expect(typeof exposed.getSessionId).toBe("function");
    expect(typeof exposed.getDistinctId).toBe("function");
    expect(typeof exposed.register).toBe("function");
    expect(typeof exposed.registerForSession).toBe("function");
    expect(typeof exposed.unregisterForSession).toBe("function");

    exposed.register({ tier: "free" });
    exposed.registerForSession({ tab: "hero" });
    exposed.capture("cta_clicked", { position: "top" });
    exposed.unregisterForSession("tab");
    browser.fakeWin.history.pushState({}, "", "/rules");

    await client?.flush();

    const events = browser.fetchCalls.flatMap((c) => c.body.batch);
    expect(events.map((e) => e.event)).toEqual([
      "$pageview",
      "cta_clicked",
      "$pageview",
    ]);
    expect(events[0]?.properties).toMatchObject({
      site_key: "landing-pages",
      site_hostname: "public.ts-mc.net",
      page_key: "summer-event",
    });
    expect(events[1]?.properties).toMatchObject({
      tier: "free",
      tab: "hero",
      position: "top",
      page_key: "summer-event",
    });
    expect(events[2]?.properties?.["tab"]).toBeUndefined();
    expect(events[2]?.properties?.["$pathname"]).toBe("/rules");

    client?.destroy();
  });

  it("supports kebab-case data-page-key-attr and returns undefined when required attrs are missing", async () => {
    const browser = createFakeBrowserEnv({
      href: "https://public.ts-mc.net/promo",
      dataset: { pageKey: "promo-page" },
    });

    const missingClient = initAnalyticsFromScript(
      createScriptTag({ "data-site": "landing-pages" }),
      browser.env,
    );
    expect(missingClient).toBeUndefined();

    const client = initAnalyticsFromScript(
      createScriptTag({
        "data-site": "landing-pages",
        "data-token": "public-token-abc",
        "data-ingest": "https://analytics.sjer.red",
        "data-page-key-attr": "page-key",
        "data-friction": "false",
      }),
      browser.env,
    );
    expect(client).toBeDefined();
    await client?.flush();
    expect(browser.fetchCalls[0]?.body.batch[0]?.properties).toMatchObject({
      page_key: "promo-page",
    });
    client?.destroy();
  });
});
