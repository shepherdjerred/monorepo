import { describe, expect, it } from "vitest";
import { parseUserAgent } from "./user-agent.ts";

describe("parseUserAgent", () => {
  it("parses Chrome on macOS desktop", () => {
    expect(
      parseUserAgent(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      ),
    ).toEqual({
      browser: "Chrome",
      os: "macOS",
      deviceType: "desktop",
    });
  });

  it("parses Safari on iOS mobile", () => {
    expect(
      parseUserAgent(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
      ),
    ).toEqual({
      browser: "Safari",
      os: "iOS",
      deviceType: "mobile",
    });
  });

  it("parses Edge on Windows and Firefox on Linux", () => {
    expect(
      parseUserAgent(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0",
      ),
    ).toEqual({
      browser: "Edge",
      os: "Windows",
      deviceType: "desktop",
    });

    expect(
      parseUserAgent(
        "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0",
      ),
    ).toEqual({
      browser: "Firefox",
      os: "Linux",
      deviceType: "desktop",
    });
  });

  it("detects tablet devices and handles empty user-agents", () => {
    expect(
      parseUserAgent(
        "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1",
      ).deviceType,
    ).toBe("tablet");

    expect(parseUserAgent(null)).toEqual({
      browser: null,
      os: null,
      deviceType: null,
    });
  });
});
