import { describe, expect, test } from "vitest";
import { DEMO_CATALOG_SUMMARY } from "./fixtures.ts";
import {
  buildChartMetadataCurlCommand,
  buildHelmPullCommand,
  buildHelmRepoAddCommand,
  buildHelmShowValuesCommand,
  catalogSearchFor,
  chartsDocumentTitle,
  computeCatalogCounts,
  expandedNamesOf,
  filterCharts,
  isFirstPartyVersion,
  latestBuildSummary,
  nextChartSort,
  parseCatalogSummary,
  quotaMeterState,
  shortFingerprint,
  sortCharts,
  validateCatalogSearch,
} from "./model.ts";
import {
  createChartsShortcutRegistry,
  registerChartsShortcuts,
} from "./shortcuts.ts";

function makeShortcutKey(key: string) {
  return {
    key,
    code: "",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    target: null,
    defaultPrevented: false,
    preventDefault: (): void => {
      // No-op in synthetic shortcut unit test.
    },
  };
}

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

  test("sorts charts by name, releases, size, and published date", () => {
    const byReleasesDesc = sortCharts(DEMO_CATALOG_SUMMARY.charts, {
      key: "releases",
      direction: "desc",
    });
    expect(byReleasesDesc[0]?.name).toBe("delivery");

    const bySizeDesc = sortCharts(DEMO_CATALOG_SUMMARY.charts, {
      key: "size",
      direction: "desc",
    });
    expect(bySizeDesc[0]?.name).toBe("argo-cd");

    const byPublishedDesc = sortCharts(DEMO_CATALOG_SUMMARY.charts, {
      key: "published",
      direction: "desc",
    });
    expect(byPublishedDesc[0]?.name).toBe("delivery");

    expect(nextChartSort({ key: "name", direction: "asc" }, "name")).toEqual({
      key: "name",
      direction: "desc",
    });
    expect(nextChartSort({ key: "name", direction: "asc" }, "size")).toEqual({
      key: "size",
      direction: "desc",
    });
  });

  test("builds copyable Helm and metadata CLI commands and document titles", () => {
    expect(buildHelmRepoAddCommand()).toBe(
      "helm repo add homelab https://charts.tailnet-1a49.ts.net && helm repo update",
    );
    expect(buildHelmPullCommand("delivery", "2.0.0-101844")).toBe(
      "helm pull delivery --repo https://charts.tailnet-1a49.ts.net --version 2.0.0-101844",
    );
    expect(buildHelmShowValuesCommand("delivery", "2.0.0-101844")).toBe(
      "helm show values delivery --repo https://charts.tailnet-1a49.ts.net --version 2.0.0-101844",
    );
    expect(buildChartMetadataCurlCommand("delivery", "2.0.0-101844")).toBe(
      "curl -fsSL https://charts.tailnet-1a49.ts.net/api/charts/delivery/2.0.0-101844",
    );

    expect(chartsDocumentTitle("all")).toBe("Catalog · Charts");
    expect(chartsDocumentTitle("first-party")).toBe("First-party · Charts");
    expect(chartsDocumentTitle("upstream")).toBe("Upstream mirrors · Charts");
    expect(chartsDocumentTitle("all", "delivery")).toBe("delivery · Charts");
  });

  test("registers per-shell keyboard shortcuts and populates shortcut sheet groups", () => {
    const registry = createChartsShortcutRegistry();
    const calls: string[] = [];
    const unregister = registerChartsShortcuts(registry, {
      onFilterChange: (kind) => {
        calls.push(`filter:${kind}`);
      },
      onFocusSearch: () => {
        calls.push("search");
      },
      onMoveSelection: (delta) => {
        calls.push(`move:${String(delta)}`);
      },
      onInspectSelected: () => {
        calls.push("inspect");
        return true;
      },
      onToggleExpandSelected: () => {
        calls.push("expand");
        return true;
      },
      onRefresh: () => {
        calls.push("refresh");
      },
      onOpenShortcuts: () => {
        calls.push("help");
      },
    });

    const groups = registry.sheet().map((g) => g.group);
    expect(groups).toEqual(["Navigation", "Catalog", "General"]);

    expect(registry.handleKeyDown(makeShortcutKey("j"))).toBe(true);
    expect(registry.handleKeyDown(makeShortcutKey("r"))).toBe(true);
    expect(registry.handleKeyDown(makeShortcutKey("?"))).toBe(true);
    expect(calls).toEqual(["move:1", "refresh", "help"]);

    unregister();
    registry.destroy();
  });
});
