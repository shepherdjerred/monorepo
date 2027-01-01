import { describe, expect, test } from "vitest";
import {
  matchHostPattern,
  resolveProjectForUrl,
  siteLabelForUrl,
} from "./site-routing.ts";

describe("site-routing", () => {
  test("routes first-party production and tailnet sites to their owning Tracker projects", () => {
    expect(resolveProjectForUrl("https://ts-mc.net/forums")).toBe("the-storm");
    expect(resolveProjectForUrl("https://stats.ts-mc.net/players")).toBe(
      "the-storm",
    );
    expect(resolveProjectForUrl("https://docs.ts-mc.net/")).toBe("the-storm");
    expect(resolveProjectForUrl("https://streambot.sjer.red/rooms")).toBe(
      "streambot",
    );
    expect(resolveProjectForUrl("https://scout-for-lol.com/matches")).toBe(
      "scout",
    );
    expect(resolveProjectForUrl("https://beta.scout-for-lol.com/")).toBe(
      "scout",
    );
    expect(resolveProjectForUrl("https://hub.tailnet-1a49.ts.net/merge")).toBe(
      "ops-console",
    );
    expect(
      resolveProjectForUrl("https://tracker.tailnet-1a49.ts.net/issues/AI-1"),
    ).toBe("tracker");
    expect(resolveProjectForUrl("https://delivery.tailnet-1a49.ts.net/")).toBe(
      "delivery",
    );
    expect(resolveProjectForUrl("https://errors.tailnet-1a49.ts.net/")).toBe(
      "errors",
    );
    expect(resolveProjectForUrl("https://sjer.red/blog")).toBe("websites");
    expect(resolveProjectForUrl("https://woodpecker.sjer.red/repos")).toBe(
      "ci-verification",
    );
    expect(resolveProjectForUrl("https://grafana.tailnet-1a49.ts.net/")).toBe(
      "homelab",
    );
  });

  test("returns null for unmapped external URLs and malformed URLs", () => {
    expect(resolveProjectForUrl("https://example.com/page")).toBeNull();
    expect(resolveProjectForUrl("not a url")).toBeNull();
  });

  test("custom rules take precedence over built-in site routes", () => {
    expect(
      resolveProjectForUrl("https://staging.ts-mc.net/test", [
        { pattern: "staging.ts-mc.net", projectSlug: "homelab" },
      ]),
    ).toBe("homelab");
  });

  test("wildcard matching only matches subdomains, not bare apex or suffixes", () => {
    expect(matchHostPattern("stats.ts-mc.net", "*.ts-mc.net")).toBe(true);
    expect(matchHostPattern("ts-mc.net", "*.ts-mc.net")).toBe(false);
    expect(matchHostPattern("notts-mc.net", "*.ts-mc.net")).toBe(false);
  });

  test("derives readable site labels for issue titles", () => {
    expect(siteLabelForUrl("https://ts-mc.net/")).toBe("The Storm");
    expect(siteLabelForUrl("https://hub.tailnet-1a49.ts.net/")).toBe("Hub");
    expect(siteLabelForUrl("https://www.example.com/foo")).toBe("example.com");
  });
});
