import { describe, expect, it } from "vitest";
import {
  extractReferrerDomain,
  extractUtmParams,
  generateUuid,
  isAllowedHostname,
  isTrackingBlocked,
  normalizeIngestEndpoint,
} from "./shared.ts";

describe("isTrackingBlocked", () => {
  it("blocks when navigator doNotTrack is 1 or yes", () => {
    expect(isTrackingBlocked({ doNotTrack: "1" })).toBe(true);
    expect(isTrackingBlocked({ doNotTrack: "yes" })).toBe(true);
    expect(isTrackingBlocked({ doNotTrack: "YES" })).toBe(true);
  });

  it("blocks when windowDoNotTrack is 1 or yes", () => {
    expect(isTrackingBlocked({ windowDoNotTrack: "1" })).toBe(true);
    expect(isTrackingBlocked({ windowDoNotTrack: "yes" })).toBe(true);
  });

  it("blocks when globalPrivacyControl is true", () => {
    expect(isTrackingBlocked({ globalPrivacyControl: true })).toBe(true);
  });

  it("allows when neither DNT nor GPC is active", () => {
    expect(
      isTrackingBlocked({
        doNotTrack: "0",
        windowDoNotTrack: undefined,
        globalPrivacyControl: false,
      }),
    ).toBe(false);
    expect(isTrackingBlocked({})).toBe(false);
  });

  it("respects opt-out flags for DNT and GPC independently", () => {
    expect(
      isTrackingBlocked(
        { doNotTrack: "1", globalPrivacyControl: false },
        { respectDnt: false, respectGpc: true },
      ),
    ).toBe(false);
    expect(
      isTrackingBlocked(
        { doNotTrack: "0", globalPrivacyControl: true },
        { respectDnt: true, respectGpc: false },
      ),
    ).toBe(false);
  });
});

describe("isAllowedHostname", () => {
  it("performs exact case-insensitive matches when allowedHosts is provided", () => {
    expect(isAllowedHostname("ts-mc.net", ["ts-mc.net"])).toBe(true);
    expect(isAllowedHostname("TS-MC.NET", ["ts-mc.net"])).toBe(true);
    expect(isAllowedHostname("ts-mc.net.", ["ts-mc.net"])).toBe(true);
    expect(isAllowedHostname("staging.ts-mc.net", ["ts-mc.net"])).toBe(false);
    expect(isAllowedHostname("localhost", ["ts-mc.net"])).toBe(false);
  });

  it("allows local or tailnet hosts only when explicitly listed", () => {
    expect(isAllowedHostname("localhost", ["localhost"])).toBe(true);
    expect(
      isAllowedHostname("box.tailnet-abc12.ts.net", [
        "box.tailnet-abc12.ts.net",
      ]),
    ).toBe(true);
  });

  it("rejects local, loopback, and tailnet hosts by default", () => {
    expect(isAllowedHostname("localhost")).toBe(false);
    expect(isAllowedHostname("app.localhost")).toBe(false);
    expect(isAllowedHostname("127.0.0.1")).toBe(false);
    expect(isAllowedHostname("[::1]")).toBe(false);
    expect(isAllowedHostname("::1")).toBe(false);
    expect(isAllowedHostname("dev.tailnet-abc12.ts.net")).toBe(false);
    expect(isAllowedHostname("")).toBe(false);
  });

  it("allows normal production hostnames when allowedHosts is omitted", () => {
    expect(isAllowedHostname("sjer.red")).toBe(true);
    expect(isAllowedHostname("scout-for-lol.com")).toBe(true);
  });
});

describe("extractReferrerDomain", () => {
  it("returns external referring hostname lowercased", () => {
    expect(
      extractReferrerDomain(
        "https://News.YCombinator.com/item?id=1",
        "sjer.red",
      ),
    ).toBe("news.ycombinator.com");
  });

  it("returns undefined for same-host, empty, invalid, or non-http referrers", () => {
    expect(
      extractReferrerDomain("https://sjer.red/posts", "sjer.red"),
    ).toBeUndefined();
    expect(
      extractReferrerDomain("https://sjer.red/posts", "sjer.red:443"),
    ).toBeUndefined();
    expect(extractReferrerDomain("", "sjer.red")).toBeUndefined();
    expect(extractReferrerDomain("not a url", "sjer.red")).toBeUndefined();
    expect(
      extractReferrerDomain(["javascript", "alert(1)"].join(":"), "sjer.red"),
    ).toBeUndefined();
  });
});

describe("extractUtmParams", () => {
  it("extracts present non-empty UTM params and ignores others", () => {
    expect(
      extractUtmParams(
        "?utm_source=discord&utm_medium=bot&utm_campaign=launch&utm_content=cta&utm_term=lol&foo=bar",
      ),
    ).toEqual({
      utm_source: "discord",
      utm_medium: "bot",
      utm_campaign: "launch",
      utm_content: "cta",
      utm_term: "lol",
    });
  });

  it("omits empty or absent UTM params", () => {
    expect(extractUtmParams("utm_source=&utm_medium=social")).toEqual({
      utm_medium: "social",
    });
    expect(extractUtmParams("")).toEqual({});
  });
});

describe("normalizeIngestEndpoint", () => {
  it("appends /v1/capture cleanly without duplicating", () => {
    expect(normalizeIngestEndpoint("https://analytics.sjer.red")).toBe(
      "https://analytics.sjer.red/v1/capture",
    );
    expect(normalizeIngestEndpoint("https://analytics.sjer.red///")).toBe(
      "https://analytics.sjer.red/v1/capture",
    );
    expect(
      normalizeIngestEndpoint("https://analytics.sjer.red/v1/capture"),
    ).toBe("https://analytics.sjer.red/v1/capture");
  });
});

describe("generateUuid", () => {
  it("produces unique RFC 4122 v4 UUIDs", () => {
    const first = generateUuid();
    const second = generateUuid();
    const uuidPattern =
      /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/iu;
    expect(first).toMatch(uuidPattern);
    expect(second).toMatch(uuidPattern);
    expect(first).not.toBe(second);
  });
});
