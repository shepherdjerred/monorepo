import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import { verifyChartArchiveDigest } from "./chart-fetcher.js";

describe("verifyChartArchiveDigest", () => {
  test("accepts matching SHA-256 digest", () => {
    const bytes = new TextEncoder().encode("chart-archive-bytes");
    const expected = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    expect(() =>
      verifyChartArchiveDigest(bytes, expected, "connect@2.4.3"),
    ).not.toThrow();
  });

  test("fails closed on SHA-256 mismatch", () => {
    const bytes = new TextEncoder().encode("tampered-chart-bytes");
    const wrong = `sha256:${"0".repeat(64)}`;
    expect(() =>
      verifyChartArchiveDigest(bytes, wrong, "connect@2.4.3"),
    ).toThrow(/archive SHA-256 mismatch/u);
  });

  test("fails closed on malformed expected digest", () => {
    const bytes = new TextEncoder().encode("chart-archive-bytes");
    expect(() =>
      verifyChartArchiveDigest(bytes, "not-a-digest", "connect@2.4.3"),
    ).toThrow(/Invalid expected SHA-256 digest/u);
  });
});
