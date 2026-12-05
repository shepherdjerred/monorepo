import { describe, expect, it } from "vitest";
import { extractGeoIp } from "./geoip.ts";

describe("extractGeoIp", () => {
  it("extracts uppercase 2-letter country and decoded city for web events", () => {
    expect(
      extractGeoIp({
        source: "web",
        headers: {
          cfIpCountry: "us",
          cfIpCity: "San%20Francisco",
        },
      }),
    ).toEqual({
      countryCode: "US",
      city: "San Francisco",
    });
  });

  it("ignores Cloudflare sentinel country codes XX and T1 and malformed codes", () => {
    expect(
      extractGeoIp({
        source: "web",
        headers: { cfIpCountry: "XX", cfIpCity: "Seattle" },
      }),
    ).toEqual({ countryCode: null, city: "Seattle" });

    expect(
      extractGeoIp({
        source: "web",
        headers: { cfIpCountry: "T1", cfIpCity: "" },
      }),
    ).toEqual({ countryCode: null, city: null });

    expect(
      extractGeoIp({
        source: "web",
        headers: { cfIpCountry: "USA" },
      }),
    ).toEqual({ countryCode: null, city: null });
  });

  it("caps city length to 64 characters and strips control characters", () => {
    const longCity = `A\u0000${"b".repeat(100)}`;
    const result = extractGeoIp({
      source: "web",
      headers: { cfIpCountry: "CA", cfIpCity: longCity },
    });
    expect(result.countryCode).toBe("CA");
    expect(result.city?.length).toBe(64);
    expect(result.city?.includes("\u0000")).toBe(false);
  });

  it("returns nulls for non-web sources or when disableGeoip is true", () => {
    expect(
      extractGeoIp({
        source: "minecraft",
        headers: { cfIpCountry: "US", cfIpCity: "Seattle" },
      }),
    ).toEqual({ countryCode: null, city: null });

    expect(
      extractGeoIp({
        source: "web",
        disableGeoip: true,
        headers: { cfIpCountry: "US", cfIpCity: "Seattle" },
      }),
    ).toEqual({ countryCode: null, city: null });
  });
});
