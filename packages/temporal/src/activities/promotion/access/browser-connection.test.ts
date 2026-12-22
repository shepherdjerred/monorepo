import { afterEach, describe, expect, test, vi } from "vitest";
import { PromotionBrowser } from "#activities/promotion/browser.ts";
import { promotionTarget } from "#activities/promotion/manifest.ts";
import { resolvePromotionBrowserConnection } from "./browser-connection.ts";
import { installChallengeCapture } from "./challenge-scripts.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("resolvePromotionBrowserConnection", () => {
  test("prefers first-party browser env over PinchTab when configured", () => {
    const conn = resolvePromotionBrowserConnection({
      BROWSER_INTERNAL_URL: "http://browser.browser.svc.cluster.local:7490/",
      BROWSER_TOKEN_TEMPORAL: "tok-temporal",
      PINCHTAB_BASE_URL: "http://pinchtab.pinchtab.svc.cluster.local:9867",
      PINCHTAB_TOKEN: "tok-pinchtab",
    });
    expect(conn).toEqual({
      baseUrl: "http://browser.browser.svc.cluster.local:7490",
      token: "tok-temporal",
      protocol: "first-party",
    });
  });

  test("falls back to PinchTab when first-party browser env is absent", () => {
    const conn = resolvePromotionBrowserConnection({
      PINCHTAB_BASE_URL: "http://pinchtab.pinchtab.svc.cluster.local:9867/",
      PINCHTAB_TOKEN: "tok-pinchtab",
    });
    expect(conn).toEqual({
      baseUrl: "http://pinchtab.pinchtab.svc.cluster.local:9867",
      token: "tok-pinchtab",
      protocol: "pinchtab",
    });
  });
});

describe("PromotionBrowser first-party protocol (AI-374)", () => {
  test("sends installChallengeCapture via openTab initScript before navigation", async () => {
    const calls: { url: string; method: string; body: unknown }[] = [];
    const target = promotionTarget("builtbybit");
    vi.stubGlobal(
      "fetch",
      async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        const body: unknown =
          typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
        calls.push({ url, method: init?.method ?? "GET", body });
        if (url.endsWith("/v1/profiles/storm-promotion-builtbybit/start")) {
          return Response.json({ id: "sess_promo_1" });
        }
        if (url.endsWith("/v1/tabs/open")) {
          return Response.json({ id: "tab_promo_1", tabId: "tab_promo_1" });
        }
        if (url.endsWith("/v1/tabs/tab_promo_1/evaluate")) {
          return Response.json({ result: target.url });
        }
        if (url.endsWith("/v1/tabs/tab_promo_1/close")) {
          return Response.json({ closed: true });
        }
        if (url.endsWith("/v1/sessions/sess_promo_1/tabs")) {
          return Response.json([]);
        }
        return new Response("not found", { status: 404 });
      },
    );

    const browser = new PromotionBrowser(
      target,
      "http://browser.browser.svc.cluster.local:7490",
      "tok-temporal",
      {
        signal: new AbortController().signal,
        protocol: "first-party",
      },
    );
    await browser.open(target.url);
    await browser.close();

    const openCall = calls.find((c) => c.url.endsWith("/v1/tabs/open"));
    expect(openCall?.body).toEqual({
      sessionId: "sess_promo_1",
      url: target.url,
      initScript: installChallengeCapture,
    });
    // Must not re-evaluate installChallengeCapture after navigation in first-party mode.
    const postNavCaptureEval = calls.filter(
      (c) =>
        c.url.endsWith("/evaluate") &&
        JSON.stringify(c.body).includes("stormCaptchaCapture"),
    );
    expect(postNavCaptureEval).toHaveLength(0);
  });
});
