import { describe, expect, test } from "vitest";
import { sanitizePublicFaviconDomain } from "#src/server/proxy/favicon-routes.ts";

describe("sanitizePublicFaviconDomain", () => {
  test("accepts public hostnames and strips www prefix", () => {
    expect(sanitizePublicFaviconDomain("legalshield.com")).toBe(
      "legalshield.com",
    );
    expect(sanitizePublicFaviconDomain("WWW.Docs.GitHub.COM")).toBe(
      "docs.github.com",
    );
  });

  test("rejects private, local, tailscale, IP, and malformed inputs", () => {
    expect(sanitizePublicFaviconDomain("")).toBeNull();
    expect(sanitizePublicFaviconDomain("localhost")).toBeNull();
    expect(sanitizePublicFaviconDomain("jobs.tailnet.ts.net")).toBeNull();
    expect(sanitizePublicFaviconDomain("printer.local")).toBeNull();
    expect(sanitizePublicFaviconDomain("service.internal")).toBeNull();
    expect(sanitizePublicFaviconDomain("127.0.0.1")).toBeNull();
    expect(sanitizePublicFaviconDomain("10.0.0.1")).toBeNull();
    expect(sanitizePublicFaviconDomain("http://example.com")).toBeNull();
    expect(sanitizePublicFaviconDomain("example.com/path")).toBeNull();
  });
});
