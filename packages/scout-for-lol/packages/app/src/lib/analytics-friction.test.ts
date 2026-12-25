import {
  type BrowserRuntimeEnv,
  createAnalyticsBrowserClient,
} from "@shepherdjerred/analytics-client/browser";
import { expect, test } from "vitest";
import { buildBrowserAnalyticsClientOptions } from "#src/lib/analytics-browser-setup.ts";
import { analyticsPrivacySettings } from "#src/lib/analytics.ts";

const CONFIG = {
  projectToken: "test-token",
  ingestHost: "https://t.sjer.red",
  siteKey: "scout-beta",
  siteDomain: "beta.scout-for-lol.com",
  captureFriction: true,
} as const;

const PARAGRAPH = {
  tagName: "P",
  parentElement: null,
  getAttribute: () => null,
  closest: () => null,
};

function noop(): void {
  // The test only drives clicks.
}

function fakePage(href: string) {
  const url = new URL(href);
  const clickListeners = new Set<(event: Event) => void>();
  const sentBodies: string[] = [];
  const env: BrowserRuntimeEnv = {
    window: {
      location: url,
      history: { pushState: noop, replaceState: noop },
      scrollY: 0,
      innerHeight: 500,
      getSelection: () => null,
      addEventListener: noop,
      removeEventListener: noop,
    },
    document: {
      cookie: "",
      title: "Private title",
      referrer: "",
      visibilityState: "visible",
      body: { scrollHeight: 1000 },
      documentElement: {
        scrollHeight: 1000,
        dataset: {},
        getAttribute: () => null,
      },
      addEventListener: (type, listener) => {
        if (type === "click") clickListeners.add(listener);
      },
      removeEventListener: noop,
    },
    navigator: {},
    fetch: (_input, init) => {
      if (typeof init?.body === "string") sentBodies.push(init.body);
      return Promise.resolve(new Response(null, { status: 202 }));
    },
    resolveTarget: () => PARAGRAPH,
  };
  return {
    env,
    sentBodies,
    click: () => {
      for (const listener of clickListeners) listener(new Event("click"));
    },
  };
}

test("friction events never carry a guild ID, player name, or search text", async () => {
  const page = fakePage(
    "https://beta.scout-for-lol.com/app/g/123456789012345678/players/SecretPlayer?q=secret-search",
  );
  const client = createAnalyticsBrowserClient({
    ...buildBrowserAnalyticsClientOptions(
      CONFIG,
      analyticsPrivacySettings(CONFIG),
    ),
    env: page.env,
  });
  client.optInCapturing();
  page.click();
  page.click();
  page.click();
  await client.flush();

  const sent = page.sentBodies.join("\n");
  expect(sent).toContain('"event":"$rageclick"');
  expect(sent).toContain('"$pathname":"/app/g/:guildId/players/:alias"');
  expect(sent).not.toContain("123456789012345678");
  expect(sent).not.toMatch(/secret/iu);
  client.destroy();
});
