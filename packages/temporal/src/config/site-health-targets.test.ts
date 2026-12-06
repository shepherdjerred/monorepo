import { describe, expect, test } from "vitest";
import {
  platformModel,
  staticSiteHostnames,
} from "homelab/src/platform-model.ts";
import {
  SITE_HEALTH_RETIRED_STATIC_SITES,
  SITE_HEALTH_TARGETS,
} from "./site-health-targets.ts";

describe("SITE_HEALTH_TARGETS", () => {
  test("accounts for every non-retired static site and alias in platform-model.json", () => {
    const configuredHosts = new Set(
      SITE_HEALTH_TARGETS.map((target) => target.host),
    );
    const activeStaticHosts = platformModel.staticSites
      .flatMap((site) => staticSiteHostnames(site))
      .filter((host) => !SITE_HEALTH_RETIRED_STATIC_SITES.has(host));

    const missing = activeStaticHosts.filter(
      (host) => !configuredHosts.has(host),
    );
    expect(missing).toEqual([]);
  });

  test("excludes retired static sites and has no duplicate hosts", () => {
    const hosts = SITE_HEALTH_TARGETS.map((target) => target.host);
    expect(new Set(hosts).size).toBe(hosts.length);
    for (const retired of SITE_HEALTH_RETIRED_STATIC_SITES) {
      expect(hosts).not.toContain(retired);
    }
  });

  test("covers all six active apex www redirect domains", () => {
    const wwwHosts = SITE_HEALTH_TARGETS.filter(
      (target) => target.checkWwwRedirect,
    )
      .map((target) => target.host)
      .toSorted();

    expect(wwwHosts).toEqual([
      "better-skill-capped.com",
      "glitter-boys.com",
      "scout-for-lol.com",
      "sjer.red",
      "statically-typed.com",
      "ts-mc.net",
    ]);
  });

  test("classifies hidden static sites and hidden companion apps explicitly", () => {
    const hiddenStatic = SITE_HEALTH_TARGETS.filter(
      (target) => target.visibility === "hidden-static",
    )
      .map((target) => target.host)
      .toSorted();
    expect(hiddenStatic).toEqual([
      "beta.scout-for-lol.com",
      "ppl.glitter-boys.com",
      "public.sjer.red",
      "stocks.sjer.red",
    ]);

    const hiddenApps = SITE_HEALTH_TARGETS.filter(
      (target) => target.visibility === "hidden-app",
    )
      .map((target) => target.host)
      .toSorted();
    expect(hiddenApps).toEqual(["arcade.sjer.red", "streambot.sjer.red"]);
  });

  test("includes dynamic public sites alongside static sites", () => {
    const byHost = new Map(
      SITE_HEALTH_TARGETS.map((target) => [target.host, target]),
    );
    expect(byHost.get("ts-mc.net")).toMatchObject({
      visibility: "public",
      expectCsp: true,
      expectRobotsTxt: true,
      sitemapPath: "/sitemap.xml",
      expectFaviconIco: true,
      expectReal404: true,
      checkWwwRedirect: true,
    });
    expect(byHost.get("stats.ts-mc.net")).toMatchObject({
      visibility: "public",
      expectCsp: true,
      expectRobotsTxt: true,
      expectFaviconIco: true,
      expectReal404: true,
    });
  });
});
