import { describe, expect, test } from "vitest";
import { DEMO_CATALOG_SUMMARY } from "./fixtures.ts";
import {
  catalogSearchFor,
  computeCatalogCounts,
  expandedNamesOf,
  filterCharts,
  isFirstPartyVersion,
  latestBuildSummary,
  parseCatalogSummary,
  quotaMeterState,
  shortFingerprint,
  validateCatalogSearch,
} from "./model.ts";

describe("charts client model", () => {
  test("classifies first-party 2.0.0-N build versions vs upstream versions", () => {
    expect(isFirstPartyVersion("2.0.0-101844")).toBe(true);
    expect(isFirstPartyVersion("v1.21.2")).toBe(false);
    expect(isFirstPartyVersion("2.0.0-rc1")).toBe(false);
  });

  test("computes catalog counts and highest build summary", () => {
    const counts = computeCatalogCounts(DEMO_CATALOG_SUMMARY.charts);
    expect(counts).toEqual({
      all: 7,
      "first-party": 4,
      upstream: 3,
    });
    expect(latestBuildSummary(DEMO_CATALOG_SUMMARY.charts)).toEqual({
      version: "2.0.0-101844",
      hint: "delivery",
    });
    expect(latestBuildSummary([])).toEqual({ version: "—" });
  });

  test("filters by catalog kind and search query across retained releases", () => {
    const firstParty = filterCharts(
      DEMO_CATALOG_SUMMARY.charts,
      "first-party",
      "",
    );
    expect(firstParty.map((c) => c.name)).toEqual([
      "delivery",
      "flags",
      "golink",
      "scout-beta",
    ]);

    // Matches retained non-latest version `2.0.0-101831` on `delivery`.
    const byRetainedVersion = filterCharts(
      DEMO_CATALOG_SUMMARY.charts,
      "all",
      "101831",
    );
    expect(byRetainedVersion.map((c) => c.name)).toEqual(["delivery"]);

    // Matches content fingerprint substring.
    const byFingerprint = filterCharts(
      DEMO_CATALOG_SUMMARY.charts,
      "all",
      "90ab43e211cf",
    );
    expect(byFingerprint.map((c) => c.name)).toEqual(["golink"]);
  });

  test("formats quota severity, and URL query state", () => {
    expect(quotaMeterState(500_000, 8_589_934_592)).toEqual({
      severity: "ok",
      percentText: "<1%",
    });
    expect(quotaMeterState(80, 100)).toEqual({
      severity: "warning",
      percentText: "80%",
    });
    expect(quotaMeterState(95, 100)).toEqual({
      severity: "error",
      percentText: "95%",
    });

    const parsed = validateCatalogSearch({
      fixture: "demo",
      kind: "upstream",
      q: "cert",
      expand: "delivery,golink",
    });
    expect(parsed.fixture).toBe("demo");
    expect(parsed.kind).toBe("upstream");
    expect(parsed.q).toBe("cert");
    expect([...expandedNamesOf(parsed.expand)]).toEqual(["delivery", "golink"]);

    expect(
      catalogSearchFor({
        query: " scout ",
        filter: "first-party",
        fixture: "demo",
      }),
    ).toEqual({ fixture: "demo", kind: "first-party", q: "scout" });
    expect(
      catalogSearchFor({ query: "", filter: "all", fixture: null }),
    ).toEqual({});

    expect(shortFingerprint("sha256:0123456789abcdef9999")).toBe(
      "0123456789ab",
    );
    expect(shortFingerprint(null)).toBeNull();
  });

  test("validates CatalogSummary JSON payload strictly", () => {
    const roundTripped = parseCatalogSummary(
      structuredClone(DEMO_CATALOG_SUMMARY),
    );
    expect(roundTripped.chartCount).toBe(DEMO_CATALOG_SUMMARY.chartCount);
    expect(() => parseCatalogSummary({ invalid: true })).toThrow();
  });
});
