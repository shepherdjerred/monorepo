import { describe, expect, test } from "vitest";
import {
  formatColumnHeading,
  formatMs,
  formatOffsetMs,
  formatPercent,
  formatRatePercent,
  formatTableScalar,
  formatUsd,
  parseBucketEpochSeconds,
  parseSelectorMeta,
  rateCls,
  rateInp,
  rateLcp,
} from "./format.ts";

describe("web vitals ratings", () => {
  test("rates LCP thresholds accurately", () => {
    expect(rateLcp(null)).toEqual({ label: "No data", severity: "unknown" });
    expect(rateLcp(1800)).toEqual({ label: "Good", severity: "ok" });
    expect(rateLcp(3200)).toEqual({
      label: "Needs improvement",
      severity: "warning",
    });
    expect(rateLcp(4500)).toEqual({ label: "Poor", severity: "error" });
  });

  test("rates INP thresholds accurately", () => {
    expect(rateInp(null)).toEqual({ label: "No data", severity: "unknown" });
    expect(rateInp(120)).toEqual({ label: "Good", severity: "ok" });
    expect(rateInp(350)).toEqual({
      label: "Needs improvement",
      severity: "warning",
    });
    expect(rateInp(620)).toEqual({ label: "Poor", severity: "error" });
  });

  test("rates CLS thresholds accurately", () => {
    expect(rateCls(null)).toEqual({ label: "No data", severity: "unknown" });
    expect(rateCls(0.05)).toEqual({ label: "Good", severity: "ok" });
    expect(rateCls(0.18)).toEqual({
      label: "Needs improvement",
      severity: "warning",
    });
    expect(rateCls(0.35)).toEqual({ label: "Poor", severity: "error" });
  });
});

describe("formatting & selector metadata", () => {
  test("formats relative session offsets cleanly", () => {
    expect(formatOffsetMs(0)).toBe("+0.0s");
    expect(formatOffsetMs(4200)).toBe("+4.2s");
    expect(formatOffsetMs(72_000)).toBe("+1m 12s");
  });

  test("formats milliseconds, USD, percentages, and table scalars", () => {
    expect(formatMs(450)).toBe("450ms");
    expect(formatMs(2400)).toBe("2.4s");
    expect(formatMs(null)).toBe("—");
    expect(formatUsd(12.5)).toBe("$12.50");
    expect(formatRatePercent(0.425)).toBe("42.5%");
    expect(formatPercent(0.5)).toBe("0.5%");
    expect(formatPercent(1)).toBe("1%");
    expect(formatPercent(50)).toBe("50%");
    expect(formatTableScalar("spendUsd", 45.2)).toBe("$45.20");
    expect(formatTableScalar("p75LcpMs", 1900)).toBe("1.9s");
    expect(formatColumnHeading("costPerInstallUsd")).toBe(
      "Cost Per Install Usd",
    );
  });

  test("extracts tag, role, and track_id from selectors", () => {
    expect(
      parseSelectorMeta('button[role="menuitem"][data-track="cta-install"]'),
    ).toEqual({
      tag: "button",
      role: "menuitem",
      trackId: "cta-install",
      raw: 'button[role="menuitem"][data-track="cta-install"]',
    });
    expect(parseSelectorMeta("div.card")).toEqual({
      tag: "div",
      role: null,
      trackId: null,
      raw: "div.card",
    });
  });

  test("parses YYYY-MM-DD buckets to UTC epoch seconds", () => {
    expect(parseBucketEpochSeconds("2026-04-01", 0)).toBe(
      Math.floor(Date.parse("2026-04-01T00:00:00Z") / 1000),
    );
    expect(parseBucketEpochSeconds("invalid", 3)).toBe(3);
  });
});
