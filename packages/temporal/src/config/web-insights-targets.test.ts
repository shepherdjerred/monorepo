import { describe, expect, test } from "vitest";
import {
  platformModel,
  staticSiteHostnames,
} from "homelab/src/platform-model.ts";
import {
  WEB_INSIGHTS_BING_TARGETS,
  WEB_INSIGHTS_CLOUDFLARE_HOSTS,
  WEB_INSIGHTS_EXCLUDED_STATIC_SITES,
  WEB_INSIGHTS_GSC_TARGETS,
  WEB_INSIGHTS_PSI_TARGETS,
  WEB_INSIGHTS_VERIFIED_DOMAINS,
} from "./web-insights-targets.ts";

describe("web-insights monitor targets", () => {
  test("covers all 9 verified GSC domains and all 9 Bing sites", () => {
    expect(WEB_INSIGHTS_VERIFIED_DOMAINS).toHaveLength(9);
    expect(WEB_INSIGHTS_GSC_TARGETS.map((t) => t.site)).toEqual(
      WEB_INSIGHTS_VERIFIED_DOMAINS,
    );
    expect(WEB_INSIGHTS_BING_TARGETS.map((t) => t.site)).toEqual(
      WEB_INSIGHTS_VERIFIED_DOMAINS,
    );
    for (const target of WEB_INSIGHTS_GSC_TARGETS) {
      expect(target.propertyUrl).toBe(`sc-domain:${target.site}`);
    }
    for (const target of WEB_INSIGHTS_BING_TARGETS) {
      expect(target.siteUrl).toBe(`https://${target.site}/`);
    }
  });

  test("Cloudflare hosts account for every public static site & alias in platform-model.json", () => {
    const monitoredHosts = new Set(
      WEB_INSIGHTS_CLOUDFLARE_HOSTS.map((target) => target.host),
    );
    const publicStaticHosts = platformModel.staticSites
      .flatMap((site) => staticSiteHostnames(site))
      .filter((host) => !WEB_INSIGHTS_EXCLUDED_STATIC_SITES.has(host));

    const missing = publicStaticHosts.filter(
      (host) => !monitoredHosts.has(host),
    );
    expect(missing).toEqual([]);

    // Dynamic public sites are also covered alongside static sites.
    expect(monitoredHosts.has("ts-mc.net")).toBe(true);
    expect(monitoredHosts.has("stats.ts-mc.net")).toBe(true);
  });

  test("every Cloudflare host belongs to a known apex zone and excludes retired/hidden hosts", () => {
    const verifiedZones = new Set(WEB_INSIGHTS_VERIFIED_DOMAINS);
    for (const { host, zone } of WEB_INSIGHTS_CLOUDFLARE_HOSTS) {
      expect(verifiedZones.has(zone)).toBe(true);
      expect(host === zone || host.endsWith(`.${zone}`)).toBe(true);
      expect(WEB_INSIGHTS_EXCLUDED_STATIC_SITES.has(host)).toBe(false);
    }
  });

  test("audits all 6 flagship mobile PageSpeed Insights URLs", () => {
    expect(WEB_INSIGHTS_PSI_TARGETS.map((t) => t.url)).toEqual([
      "https://sjer.red/",
      "https://scout-for-lol.com/",
      "https://ts-mc.net/",
      "https://docs.ts-mc.net/",
      "https://better-skill-capped.com/",
      "https://glitter-boys.com/",
    ]);
    for (const target of WEB_INSIGHTS_PSI_TARGETS) {
      expect(target.strategy).toBe("mobile");
      expect(new URL(target.url).hostname).toBe(target.site);
    }
  });
});
