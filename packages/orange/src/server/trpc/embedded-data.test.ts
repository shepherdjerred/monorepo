import { describe, expect, test } from "vitest";
import { renderOrangeRoute } from "@shepherdjerred/orange/client/entry-server.tsx";
import { createBehaviorConfig } from "@shepherdjerred/orange/config.ts";
import { NOOP_ORANGE_ANALYTICS } from "@shepherdjerred/orange/server/analytics.ts";
import { createFixtureCategorizer } from "@shepherdjerred/orange/server/categorizer/fixture.ts";
import { createFixtureHnProxy } from "@shepherdjerred/orange/server/hn-proxy/fixture.ts";
import { createFixtureHnUpstream } from "@shepherdjerred/orange/server/hn-upstream/fixture.ts";
import { createHnMetrics } from "@shepherdjerred/orange/server/metrics.ts";
import { MemoryHnStore } from "@shepherdjerred/orange/server/store-memory.ts";
import { embedData } from "./embedded-data.ts";
import { createHnTrpcRouters } from "./router.ts";

const SHELL_HTML =
  '<!doctype html><html><head><title>Orange</title></head><body><div id="root"></div></body></html>';

function createTestCaller() {
  const store = new MemoryHnStore();
  const upstream = createFixtureHnUpstream();
  const behavior = createBehaviorConfig(false);
  const metrics = createHnMetrics();
  const { appRouter } = createHnTrpcRouters({
    store,
    upstream,
    proxy: createFixtureHnProxy(upstream),
    behavior,
    categorizer: createFixtureCategorizer({
      store,
      upstream,
      behavior,
      metrics,
    }),
    secrets: {
      cookieEncryptionKey: Buffer.alloc(32, 1),
      sessionHmacKey: Buffer.alloc(32, 2),
      machineToken: "test-token",
    },
    analytics: NOOP_ORANGE_ANALYTICS,
  });
  return appRouter.createCaller({
    viewer: null,
    clientIp: "127.0.0.1",
    userAgent: "vitest",
    setSessionCookie: () => {
      // noop
    },
    clearSessionCookie: () => {
      // noop
    },
  });
}

async function runEmbed(pathname: string) {
  const ssrErrors: unknown[] = [];
  const result = await embedData({
    html: SHELL_HTML,
    caller: createTestCaller(),
    url: new URL(`http://localhost:7450${pathname}`),
    deadline: new Promise(() => {
      // never times out in unit test
    }),
    renderRoute: renderOrangeRoute,
    onSsrError: (err) => {
      ssrErrors.push(err);
    },
  });
  return { result, ssrErrors };
}

describe("embedData SSR", () => {
  test("server-renders stories into #root for / and embeds renderedAt payload", async () => {
    const { result, ssrErrors } = await runEmbed("/");
    expect(ssrErrors).toEqual([]);
    expect(result.didSsr).toBe(true);
    expect(result.html).toContain('data-story-id="40001001"');
    expect(result.html).toContain('id="orange-data"');
    expect(result.html).toContain('"renderedAt":');
  });

  test("server-renders thread and comments for /item/<id>", async () => {
    const { result, ssrErrors } = await runEmbed("/item/40001001");
    expect(ssrErrors).toEqual([]);
    expect(result.didSsr).toBe(true);
    expect(result.html).toContain("hn-item-title");
    expect(result.html).toContain('id="c-');
  });
});
