import os from "node:os";
import path from "node:path";
import type { Hono } from "hono";
import { beforeAll, describe, expect, test } from "vitest";
import { createStormStatsBehaviorResolver } from "@shepherdjerred/storm-stats/server/config.ts";
import { openSeededTestApps } from "@shepherdjerred/storm-stats/server/test-harness.ts";

const NOW = new Date("2026-12-09T12:00:00Z");
const clientRoot = path.join(
  os.tmpdir(),
  `storm-stats-shell-${crypto.randomUUID()}`,
);

const shell = (client: string) =>
  `<!doctype html><html lang="en"><head><title>T</title></head><body>${client}</body></html>`;

let apps: ReturnType<typeof openSeededTestApps>;

beforeAll(async () => {
  await Bun.write(path.join(clientRoot, "index.html"), shell("current"));
  await Bun.write(path.join(clientRoot, "next.html"), shell("redesign"));
  apps = openSeededTestApps(NOW, clientRoot);
  return () => {
    apps.store.close();
  };
});

async function open(app: Hono, address: string) {
  const response = await app.request(address);
  const html = await response.text();
  return {
    status: response.status,
    client: /<body>(?<client>\w+)<\/body>/u.exec(html)?.groups?.["client"],
    title: /<title>(?<title>[^<]*)<\/title>/u.exec(html)?.groups?.["title"],
    standsIn: html.includes("data-stats-redesign"),
    location: response.headers.get("location"),
    cache: response.headers.get("cache-control"),
    policy: response.headers.get("content-security-policy"),
  };
}

/** Whatever spelling, the redesigned page is not a file on either listener. */
const DIRECT = [
  "/next.html",
  "//next.html",
  "/./next.html",
  "/Next.html",
  "/%6eext.html",
  "/assets/../next.html",
  "/assets/%2e%2e/next.html",
  "/assets/%2e%2e%2fnext.html",
];

describe("public listener, redesign off", () => {
  beforeAll(() => {
    apps.setRedesignEnabled(false);
  });

  test("serves the current site and its addresses", async () => {
    for (const address of ["/", "/activity", "/economy?tab=towns", "/server"])
      expect(await open(apps.publicApp, address), address).toMatchObject({
        status: 200,
        client: "current",
        standsIn: false,
        location: null,
      });
    for (const address of ["/events", "/perks", "/towns", "/worlds/creative"])
      expect(await open(apps.publicApp, address), address).toMatchObject({
        status: 404,
        client: "current",
        title: "Page Not Found | The Storm",
      });
  });

  test.each(DIRECT)("doesn't serve %s", async (address) => {
    const answer = await open(apps.publicApp, address);
    expect(answer.status).toBe(404);
    expect(answer.client).not.toBe("redesign");
  });
});

describe.each(["public", "staff"] as const)(
  "%s listener with the redesign",
  (listener) => {
    const app = () => (listener === "public" ? apps.publicApp : apps.staffApp);
    beforeAll(() => {
      // Staff get the redesign whatever the flag says.
      apps.setRedesignEnabled(listener === "public");
    });

    test("serves the redesigned site with each page's title", async () => {
      for (const [address, title] of [
        ["/", "Server Stats"],
        ["/events", "Events"],
        ["/perks/mining", "Mining · Perks"],
        ["/player/%3Cb%3E", "&lt;b&gt; · Player Stats"],
        ["/towns/$$%20$&", "$$ $&amp; · Towns"],
      ] as const)
        expect(await open(app(), address), address).toMatchObject({
          status: 200,
          client: "redesign",
          title: `${title} | The Storm`,
          cache: "no-cache",
        });
      expect(await open(app(), "/worlds/unknown")).toMatchObject({
        status: 404,
        client: "redesign",
        title: "Page Not Found | The Storm",
      });
    });

    test("redirects old addresses, temporarily", async () => {
      expect(await open(app(), "/minigames?tab=rwf&match=12")).toMatchObject({
        status: 302,
        location: "/games?match=12#search-and-destroy",
        cache: "no-cache",
      });
    });

    test.each([
      ["/staff/network", "Network"],
      ["/staff/bounces", "Joins and bounces"],
      ["/staff/query?town=Sample", "Player query"],
    ])("has %s for staff only", async (address, name) => {
      expect(await open(app(), address)).toMatchObject(
        listener === "staff"
          ? { status: 200, client: "redesign", title: `${name} | The Storm` }
          : {
              status: 404,
              client: "redesign",
              title: "Page Not Found | The Storm",
            },
      );
    });

    test("keeps the current client for the moderation page", async () => {
      expect(await open(app(), "/moderation")).toMatchObject({
        status: 200,
        client: "current",
        standsIn: true,
      });
    });

    test.each(DIRECT)("doesn't serve %s", async (address) => {
      const answer = await open(app(), address);
      expect(answer.client).not.toBe("redesign");
    });
  },
);

test("both clients get the same security policy", async () => {
  apps.setRedesignEnabled(false);
  const current = await open(apps.publicApp, "/");
  apps.setRedesignEnabled(true);
  const redesign = await open(apps.publicApp, "/");
  expect(redesign.client).toBe("redesign");
  expect(redesign.policy).toBe(current.policy);
});

test("without an answer from the flag service the redesign is off", async () => {
  const errors: string[] = [];
  const behavior = createStormStatsBehaviorResolver({
    env: {},
    flagSource: {
      name: "flag",
      get: () => Promise.reject(new Error("flag service unavailable")),
    },
    onSourceError: (key) => errors.push(key),
  });
  expect(await behavior.value("redesignEnabled")).toBe(false);
  expect(errors).toEqual(["redesignEnabled"]);
});
