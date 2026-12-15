import { describe, expect, test } from "vitest";
import { compareSemver, parseSemver } from "./semver-utils.ts";
import {
  candidateTagVariants,
  deriveTagPrefixes,
  extractTagPrefix,
  filterReleasesForComponent,
  matchDiscoveredTag,
} from "./tag-matching.ts";

describe("parseSemver embedded component tags", () => {
  test("parses underscore, slash, hyphen, and scoped @ tag delimiters", () => {
    expect(parseSemver("oxlint_v1.97.0")).toEqual({
      major: 1,
      minor: 97,
      patch: 0,
      prerelease: undefined,
    });
    expect(parseSemver("experimental/v0.301.1")).toEqual({
      major: 0,
      minor: 301,
      patch: 1,
      prerelease: undefined,
    });
    expect(parseSemver("sha2-v0.10.9")).toEqual({
      major: 0,
      minor: 10,
      patch: 9,
      prerelease: undefined,
    });
    expect(parseSemver("bun-v1.3.2")).toEqual({
      major: 1,
      minor: 3,
      patch: 2,
      prerelease: undefined,
    });
    expect(parseSemver("@tanstack/react-router@1.120.0")).toEqual({
      major: 1,
      minor: 120,
      patch: 0,
      prerelease: undefined,
    });
    expect(compareSemver("oxlint_v1.97.0", "1.97.0")).toBe(0);
    expect(compareSemver("@tanstack/react-router@1.120.0", "1.120.0")).toBe(0);
  });
});

describe("tag-matching", () => {
  test("extracts component prefixes and treats plain semver tags as unprefixed", () => {
    expect(extractTagPrefix("v1.2.3")).toBeUndefined();
    expect(extractTagPrefix("1.2.3")).toBeUndefined();
    expect(extractTagPrefix("v1.2.3-rc.1")).toBeUndefined();
    expect(extractTagPrefix("oxlint_v1.97.0")).toBe("oxlint");
    expect(extractTagPrefix("experimental/v0.301.1")).toBe("experimental");
    expect(extractTagPrefix("sha2-v0.10.9")).toBe("sha2");
    expect(extractTagPrefix("bun-v1.3.2")).toBe("bun");
    expect(extractTagPrefix("@tanstack/react-router@1.120.0")).toBe(
      "@tanstack/react-router",
    );
  });

  test("derives ranked prefixes including unscoped names, experimental, and hyphen/underscore variants", () => {
    expect(
      deriveTagPrefixes({ packageName: "@tanstack/react-router" }),
    ).toEqual([
      "@tanstack/react-router",
      "react-router",
      "@tanstack/react_router",
      "react_router",
    ]);

    const otel = deriveTagPrefixes({ packageName: "@opentelemetry/sdk-node" });
    expect(otel).toContain("@opentelemetry/sdk-node");
    expect(otel).toContain("sdk-node");
    expect(otel).toContain("sdk_node");
    expect(otel).toContain("experimental");
  });

  test("filters monorepo releases to matching component and avoids cross-contamination", () => {
    const oxcReleases = [
      { tagName: "oxc_v1.97.0" },
      { tagName: "oxlint_v1.97.0" },
      { tagName: "oxlint_v1.96.0" },
      { tagName: "v1.97.0" },
    ];
    expect(
      filterReleasesForComponent(oxcReleases, { packageName: "oxlint" }).map(
        (r) => r.tagName,
      ),
    ).toEqual(["oxlint_v1.97.0", "oxlint_v1.96.0"]);

    const otelReleases = [
      { tagName: "v2.0.0" },
      { tagName: "experimental/v0.301.1" },
      { tagName: "other-pkg/v0.301.1" },
    ];
    expect(
      filterReleasesForComponent(otelReleases, {
        packageName: "@opentelemetry/exporter-logs-otlp-http",
      }).map((r) => r.tagName),
    ).toEqual(["experimental/v0.301.1"]);

    const rustCryptoReleases = [
      { tagName: "sha2-v0.10.9" },
      { tagName: "md-5-v0.10.6" },
      { tagName: "blake2-v0.10.6" },
    ];
    expect(
      filterReleasesForComponent(rustCryptoReleases, {
        packageName: "sha2",
      }).map((r) => r.tagName),
    ).toEqual(["sha2-v0.10.9"]);

    const routerReleases = [
      { tagName: "@tanstack/react-router@1.120.0" },
      { tagName: "@tanstack/router-core@1.120.0" },
    ];
    expect(
      filterReleasesForComponent(routerReleases, {
        packageName: "@tanstack/react-router",
      }).map((r) => r.tagName),
    ).toEqual(["@tanstack/react-router@1.120.0"]);

    const plainFallback = [
      { tagName: "v1.4.0" },
      { tagName: "unrelated-v1.4.0" },
    ];
    expect(
      filterReleasesForComponent(plainFallback, {
        packageName: "my-lib",
      }).map((r) => r.tagName),
    ).toEqual(["v1.4.0"]);
  });

  test("generates capped candidateTagVariants prioritizing discovered tags", () => {
    const withDiscovered = candidateTagVariants(
      "1.97.0",
      { packageName: "oxlint" },
      ["oxc_v1.97.0", "oxlint_v1.97.0", "oxlint_v1.96.0"],
    );
    expect(withDiscovered[0]).toBe("oxlint_v1.97.0");
    expect(withDiscovered).toContain("v1.97.0");
    expect(withDiscovered.length).toBeLessThanOrEqual(12);

    const otelVariants = candidateTagVariants("0.301.1", {
      packageName: "@opentelemetry/sdk-node",
    });
    expect(otelVariants).toContain("@opentelemetry/sdk-node@0.301.1");
    expect(otelVariants).toContain("experimental/v0.301.1");
    expect(otelVariants.length).toBeLessThanOrEqual(12);

    const bunVariants = candidateTagVariants("1.3.2", {
      packageName: "bun",
      lookupName: "oven-sh/bun",
    });
    expect(bunVariants).toContain("bun-v1.3.2");

    const mavenVariants = candidateTagVariants("3.3.1", {
      packageName: "tools.jackson.core:jackson-databind",
    });
    expect(mavenVariants.slice(0, 5)).toContain("jackson-databind-3.3.1");
  });

  test("matchDiscoveredTag selects the highest-ranked matching tag", () => {
    expect(
      matchDiscoveredTag(
        ["oxc_v1.97.0", "oxlint_v1.97.0", "v1.97.0"],
        "1.97.0",
        { packageName: "oxlint" },
      ),
    ).toBe("oxlint_v1.97.0");
    expect(
      matchDiscoveredTag(
        ["react-router@1.120.0", "@tanstack/react-router@1.120.0"],
        "1.120.0",
        { packageName: "@tanstack/react-router" },
      ),
    ).toBe("@tanstack/react-router@1.120.0");
    expect(
      matchDiscoveredTag(["oxc_v1.97.0"], "1.97.0", { packageName: "oxlint" }),
    ).toBeUndefined();
  });
});
