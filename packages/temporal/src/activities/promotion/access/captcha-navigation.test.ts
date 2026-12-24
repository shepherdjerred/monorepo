import { expect, it } from "vitest";
import { z } from "zod/v4";
import { PromotionBrowser } from "#activities/promotion/browser.ts";
import {
  browserSessionFixtureRoute,
  fixtureActionResult,
  fixtureConnection,
} from "./browser-test-support.ts";
import { promotionTarget } from "#activities/promotion/manifest.ts";
import { installChallengeCapture, readChallenge } from "./challenge-scripts.ts";

it("captures from the first document and reads each new document's own state", async () => {
  const target = promotionTarget("pmc");
  let generation = 1;
  const evaluated: string[] = [];
  function evaluate(expression: string): Response {
    evaluated.push(expression);
    if (expression === "location.href")
      return Response.json({ result: target.url });
    if (expression === readChallenge)
      return Response.json({
        result: { type: "RecaptchaV2TaskProxyless", websiteKey: "fixture" },
      });
    return expression === "window.__stormCaptchaCapture.documentId"
      ? Response.json({ result: "document-" + String(generation) })
      : new Response("Unexpected expression", { status: 500 });
  }
  let opened: unknown;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const path = new URL(request.url).pathname;
      if (path === "/v1/tabs/open") opened = await request.clone().json();
      const session = browserSessionFixtureRoute(path, target);
      if (session !== undefined) return session;
      if (path.endsWith("/action")) {
        generation++;
        return Response.json({ ...fixtureActionResult, navigated: true });
      }
      if (path.endsWith("/evaluate")) {
        const { expression } = z
          .object({ expression: z.string() })
          .parse(await request.json());
        return evaluate(expression);
      }
      return new Response("Unexpected route", { status: 500 });
    },
  });
  try {
    const browser = new PromotionBrowser(target, fixtureConnection(server), {
      signal: new AbortController().signal,
    });
    await browser.open(target.url);
    expect(opened).toEqual({
      sessionId: "session",
      url: target.url,
      initScript: installChallengeCapture,
    });
    const before = await browser.challengeContext();
    expect(before.documentId).toBe("document-1");
    await browser.followLink({ kind: "click", ref: "e1" }, target.url);
    const after = await browser.challengeContext();
    expect(after.documentId).toBe("document-2");
    // Installing it after the page ran would miss a widget that renders at once.
    expect(evaluated).not.toContain(installChallengeCapture);
  } finally {
    await server.stop(true);
  }
});
