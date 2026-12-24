import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import { StaticProvider } from "@shepherdjerred/feature-flags/providers/static.ts";
import type { GitHubReleaseNote } from "@shepherdjerred/ops-clients/github.ts";
import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";
import { afterEach, describe, expect, test } from "vitest";
import { fetchCandidateChangelogEvidence } from "./changelog-fetcher.ts";
import {
  collectLiveClusterSnapshot,
  resolveRunningVersion,
  type LiveClusterSnapshot,
} from "./cluster-versions.ts";
import {
  isRenovateLlmDeltaEnabled,
  RENOVATE_LLM_DELTA_FLAG_KEY,
  synthesizeRenovateVersionDelta,
} from "./llm-synthesizer.ts";
import { resolveUpstreamRegistryInfo } from "./registry-resolver.ts";
import {
  parseCatalogManifest,
  parseMiseTomlManifest,
  parseRootPackageJsonManifest,
  parseTofuProvidersManifest,
} from "./repo-pins.ts";
import { runRenovateDeltaEnrichmentPipeline } from "./renovate-delta.ts";
import type { RepoPinEntry } from "./version-resolver.ts";
import { isWebResearchEnabled } from "./research-stage.ts";

function requestUrl(input: string | URL | Request): string {
  if (typeof input === "string") {
    return input;
  }
  return input instanceof URL ? input.href : input.url;
}

const k8sRawFetch: Fetch = async (input) => {
  const url = requestUrl(input);
  if (url.includes("/api/v1/pods")) {
    return Response.json({
      items: [
        {
          spec: {
            containers: [{ image: "temporalio/server:1.32.2@sha256:7bf6" }],
          },
        },
      ],
    });
  }
  return Response.json({
    items: [
      {
        metadata: { name: "cert-manager" },
        spec: {
          source: { chart: "cert-manager", targetRevision: "v1.21.3" },
        },
        status: {
          sync: { revision: "v1.21.3" },
          summary: {
            images: ["quay.io/jetstack/cert-manager-controller:v1.21.3"],
          },
        },
      },
    ],
  });
};

const registryFakeFetch: Fetch = async (input) => {
  const url = requestUrl(input);
  if (url.startsWith("https://registry.npmjs.org/")) {
    return Response.json({
      description: "Async state management",
      repository: {
        url: "git+https://github.com/TanStack/query.git",
      },
    });
  }
  if (url.startsWith("https://crates.io/api/v1/crates/serde")) {
    return Response.json({
      crate: {
        description: "Serialization framework",
        repository: "https://github.com/serde-rs/serde",
      },
    });
  }
  if (url === "https://pypi.org/pypi/ruff/0.14.0/json") {
    return Response.json({
      info: {
        summary: "Fast Python linter",
        project_urls: {
          Repository: "https://github.com/astral-sh/ruff",
        },
      },
    });
  }
  return new Response("not found", { status: 404 });
};

function buildSampleManifestMap(): Map<string, RepoPinEntry> {
  const byKey = new Map<string, RepoPinEntry>();
  parseCatalogManifest(
    JSON.stringify({
      entries: [
        {
          name: "ghcr.io/helm/chartmuseum",
          value:
            "v0.14.0@sha256:121830e237c3a0d2b875f73905944d6ff301fdd7881c5abdec5f24f5549537e8",
          management: {
            managed: true,
            datasource: "docker",
            packageName: "helm/chartmuseum",
          },
        },
        {
          name: "argo-cd",
          value: "10.18.2",
          management: {
            managed: true,
            datasource: "helm",
          },
        },
      ],
    }),
    byKey,
  );
  parseRootPackageJsonManifest(
    JSON.stringify({
      packageManager: "bun@1.4.5",
      devDependencies: {
        prettier: "^3.9.9",
      },
    }),
    byKey,
  );
  parseMiseTomlManifest(
    [
      "[tools]",
      'bun = "1.4.5"',
      '"aqua:temporalio/cli" = "1.10.1"',
      "# renovate: datasource=github-releases depName=corretto/corretto-25 versioning=loose",
      'java = "corretto-25.0.5.1.2"',
    ].join("\n"),
    byKey,
  );
  parseTofuProvidersManifest(
    JSON.stringify({
      providers: [
        {
          registryUrl: "https://registry.opentofu.org",
          source: "hashicorp/aws",
          version: "6.68.0",
        },
      ],
    }),
    byKey,
  );
  return byKey;
}

describe("Renovate version-delta dual resolver & manifests", () => {
  test("resolves live cluster versions across pods, Argo charts, kubelet, and Talos", () => {
    const byKey = buildSampleManifestMap();
    const cluster: LiveClusterSnapshot = {
      podImages: [
        "ghcr.io/helm/chartmuseum:v0.13.0@sha256:9999999999999999999999999999999999999999999999999999999999999999",
      ],
      argoImages: [],
      argoChartVersions: new Map([["argo-cd", "10.17.0"]]),
      kubeletVersion: "1.34.1",
      talosVersion: "1.11.5",
    };

    expect(
      resolveRunningVersion({
        packageName: "helm/chartmuseum",
        aliases: byKey.get("helm/chartmuseum")?.aliases ?? [],
        ecosystem: "docker",
        snapshot: cluster,
      }),
    ).toBe("0.13.0");
    expect(
      resolveRunningVersion({
        packageName: "argo-cd",
        ecosystem: "helm",
        snapshot: cluster,
      }),
    ).toBe("10.17.0");
    expect(
      resolveRunningVersion({
        packageName: "kubernetes/kubernetes",
        snapshot: cluster,
      }),
    ).toBe("1.34.1");
    expect(
      resolveRunningVersion({
        packageName: "ghcr.io/siderolabs/installer",
        snapshot: cluster,
      }),
    ).toBe("1.11.5");
  });

  test("collects live cluster pod images, Argo chart versions, kubelet, and Talos from Kubernetes APIs", async () => {
    const snapshot = await collectLiveClusterSnapshot({
      kubernetes: {
        listNodes: async () => [
          {
            name: "torvalds",
            ready: true,
            readySince: "2026-11-01T00:00:00Z",
            osImage: "Talos (v1.11.5)",
            kubeletVersion: "v1.34.1",
          },
        ],
        listPods: async () => [],
        listArgoApplications: async () => [],
      },
      rawApi: {
        baseUrl: "https://kubernetes.default.svc:443",
        token: async () => "test-sa-token",
        fetchImpl: k8sRawFetch,
      },
    });

    expect(snapshot.kubeletVersion).toBe("1.34.1");
    expect(snapshot.talosVersion).toBe("1.11.5");
    expect(snapshot.argoChartVersions.get("cert-manager")).toBe("1.21.3");
    expect(
      resolveRunningVersion({
        packageName: "temporalio/server",
        ecosystem: "docker",
        snapshot,
      }),
    ).toBe("1.32.2");
  });
});

describe("Multi-registry cumulative changelog & compare diff fetcher", () => {
  test("resolves npm scoped packages, crates.io, PyPI, and OpenTofu providers to GitHub owner/repo", async () => {
    const baseCandidate = {
      branch: "renovate/test",
      title: "update",
      targetVersion: "2.0.0",
      runningVersion: null,
      pinnedVersion: "1.0.0",
      effectiveFromVersion: "1.0.0",
      versionsBehindCount: 1,
      consumers: [],
      updateType: "major" as const,
      state: "awaiting-approval" as const,
      isOpenPr: false,
      priorityRank: 1,
      cacheKey: "abc",
    };

    const npmInfo = await resolveUpstreamRegistryInfo({
      candidate: {
        ...baseCandidate,
        packageName: "@tanstack/query",
        ecosystem: "npm",
      },
      fetchImpl: registryFakeFetch,
    });
    expect(npmInfo.githubRepo).toEqual({ owner: "TanStack", name: "query" });

    const crateInfo = await resolveUpstreamRegistryInfo({
      candidate: {
        ...baseCandidate,
        packageName: "serde",
        ecosystem: "rust",
      },
      fetchImpl: registryFakeFetch,
    });
    expect(crateInfo.githubRepo).toEqual({ owner: "serde-rs", name: "serde" });

    const pypiInfo = await resolveUpstreamRegistryInfo({
      candidate: {
        ...baseCandidate,
        packageName: "ruff",
        ecosystem: "python",
        targetVersion: "0.14.0",
      },
      fetchImpl: registryFakeFetch,
    });
    expect(pypiInfo.githubRepo).toEqual({ owner: "astral-sh", name: "ruff" });

    const tofuInfo = await resolveUpstreamRegistryInfo({
      candidate: {
        ...baseCandidate,
        packageName: "hashicorp/aws",
        ecosystem: "terraform",
      },
      fetchImpl: registryFakeFetch,
    });
    expect(tofuInfo.githubRepo).toEqual({
      owner: "hashicorp",
      name: "terraform-provider-aws",
    });
  });

  test("fetches cumulative releases strictly in (effectiveFromVersion, targetVersion] and falls back to compareCommits", async () => {
    const releases: GitHubReleaseNote[] = [
      {
        tagName: "v0.17.0-rc.1",
        name: "v0.17.0-rc.1",
        body: "Prerelease should be excluded",
        url: "https://github.com/helm/chartmuseum/releases/tag/v0.16.2",
        prerelease: true,
        publishedAt: "2026-11-21T00:00:00Z",
      },
      {
        tagName: "v0.16.0",
        name: "v0.16.0",
        body: "- Added OIDC token caching",
        url: "https://github.com/helm/chartmuseum/releases/tag/v0.16.0",
        prerelease: false,
        publishedAt: "2026-11-20T00:00:00Z",
      },
      {
        tagName: "v0.15.0",
        name: "v0.15.0",
        body: "BREAKING CHANGE: Removed deprecated v1 storage flag endpoint",
        url: "https://github.com/helm/chartmuseum/releases/tag/v0.15.0",
        prerelease: false,
        publishedAt: "2026-11-15T00:00:00Z",
      },
      {
        tagName: "v0.14.0",
        name: "v0.14.0",
        body: "- Added index ETag header",
        url: "https://github.com/helm/chartmuseum/releases/tag/v0.14.0",
        prerelease: false,
        publishedAt: "2026-11-10T00:00:00Z",
      },
      {
        tagName: "v0.13.0",
        name: "v0.13.0",
        body: "Already running in cluster; must NOT be included",
        url: "https://github.com/helm/chartmuseum/releases/tag/v0.13.0",
        prerelease: false,
        publishedAt: "2026-11-01T00:00:00Z",
      },
    ];

    const candidate = {
      branch: "renovate/chartmuseum-0.x",
      title: "update chartmuseum",
      packageName: "helm/chartmuseum",
      sourceUrl: "https://github.com/helm/chartmuseum",
      targetVersion: "0.16.0",
      runningVersion: "0.13.0",
      pinnedVersion: "0.14.0",
      effectiveFromVersion: "0.13.0",
      versionsBehindCount: 3,
      consumers: ["version-catalog", "packages/homelab"],
      ecosystem: "docker",
      updateType: "minor" as const,
      state: "pending-checks" as const,
      isOpenPr: true,
      priorityRank: 0,
      cacheKey: "chartmuseum-0.13.0-0.16.0",
    };

    const cumulative = await fetchCandidateChangelogEvidence({
      candidate,
      github: {
        releasesBetweenWithCoverage: async () => ({ releases, complete: true }),
        compareCommits: async () => {
          throw new Error("should not call compareCommits when releases exist");
        },
      },
    });

    expect(cumulative.evidenceSource).toBe("github-releases");
    expect(cumulative.intermediateReleaseCount).toBe(3);
    expect(cumulative.text).toContain("v0.14.0");
    expect(cumulative.text).toContain("v0.15.0");
    expect(cumulative.text).toContain("v0.16.0");
    expect(cumulative.text).not.toContain("v0.13.0");
    expect(cumulative.text).not.toContain("v0.17.0-rc.1");
    expect(cumulative.releaseUrls).toEqual([
      "https://github.com/helm/chartmuseum/releases/tag/v0.14.0",
      "https://github.com/helm/chartmuseum/releases/tag/v0.15.0",
      "https://github.com/helm/chartmuseum/releases/tag/v0.16.0",
    ]);

    const compareFallback = await fetchCandidateChangelogEvidence({
      candidate,
      github: {
        releasesBetweenWithCoverage: async () => ({
          releases: [],
          complete: true,
        }),
        compareCommits: async ({ base, head }) => ({
          aheadBy: 2,
          htmlUrl: `https://github.com/helm/chartmuseum/compare/${base}...${head}`,
          commits: [
            {
              sha: "111",
              headline: "feat: support index compression",
              committedAt: "2026-11-19T00:00:00Z",
            },
          ],
        }),
      },
    });

    expect(compareFallback.evidenceSource).toBe("github-compare");
    expect(compareFallback.compareUrl).toBe(
      "https://github.com/helm/chartmuseum/compare/0.13.0...0.16.0",
    );
    expect(compareFallback.text).toContain("support index compression");
  });
});

describe("Feature flag gating, LLM synthesis fallback, and S3 pipeline", () => {
  afterEach(async () => {
    await shutdownFeatureFlags();
  });

  test("gates on temporal-renovate-llm-delta-enabled via StaticProvider and defaults on when unset", async () => {
    await initFeatureFlags({
      provider: new StaticProvider({
        [RENOVATE_LLM_DELTA_FLAG_KEY]: false,
      }),
      environment: { FEATURE_FLAGS_MODE: "static" },
    });
    expect(
      await isRenovateLlmDeltaEnabled({ FEATURE_FLAGS_MODE: "static" }),
    ).toBe(false);

    const skippedRun = await runRenovateDeltaEnrichmentPipeline({
      isFlagEnabled: () =>
        isRenovateLlmDeltaEnabled({ FEATURE_FLAGS_MODE: "static" }),
    });
    expect(skippedRun).toEqual({ skipped: true, reason: "flag-disabled" });

    await initFeatureFlags({
      provider: new StaticProvider({}),
      environment: { FEATURE_FLAGS_MODE: "static" },
    });
    expect(
      await isRenovateLlmDeltaEnabled({ FEATURE_FLAGS_MODE: "static" }),
    ).toBe(true);
  });

  test("falls back deterministically when LLM output is invalid or throws", async () => {
    const candidate = {
      branch: "renovate/chartmuseum-0.x",
      title: "update chartmuseum",
      packageName: "helm/chartmuseum",
      targetVersion: "0.16.0",
      runningVersion: "0.13.0",
      pinnedVersion: "0.14.0",
      effectiveFromVersion: "0.13.0",
      versionsBehindCount: 3,
      consumers: ["packages/homelab", "version-catalog"],
      ecosystem: "docker",
      updateType: "minor" as const,
      state: "pending-checks" as const,
      isOpenPr: true,
      priorityRank: 0,
      cacheKey: "chartmuseum-0.13.0-0.16.0",
    };

    const delta = await synthesizeRenovateVersionDelta({
      candidate,
      evidence: {
        evidenceSource: "github-releases",
        text: "BREAKING CHANGE: Removed legacy v1 storage endpoint\n- Added OIDC caching",
        compareUrl:
          "https://github.com/helm/chartmuseum/compare/v0.13.0...v0.16.0",
        releaseUrls: [
          "https://github.com/helm/chartmuseum/releases/tag/v0.16.0",
        ],
        intermediateReleaseCount: 3,
      },
      now: new Date("2026-11-21T22:00:00.000Z"),
      generateLlmText: async () => {
        throw new Error("provider quota temporarily exhausted");
      },
    });

    expect(delta.impactLevel).toBe("breaking");
    expect(delta.breakingChanges.length).toBeGreaterThan(0);
    expect(delta.repoRelevance).toContain("packages/homelab");
    expect(delta.repoRelevance).toContain("version-catalog");
    expect(delta.versionsBehindCount).toBe(3);
  });

  test("enables web research when LLM gateway credentials are configured without legacy OpenAI keys", () => {
    expect(
      isWebResearchEnabled(
        {},
        {
          ENVIRONMENT: "production",
          TEMPORAL_NAMESPACE: "prod",
          LLM_GATEWAY_URL:
            "http://llm-gateway.llm-gateway.svc.cluster.local:7480",
          LLM_GATEWAY_API_KEY: "gw_fixture_virtualkey",
        },
      ),
    ).toBe(true);
    expect(
      isWebResearchEnabled(
        {},
        {
          ENVIRONMENT: "production",
          TEMPORAL_NAMESPACE: "prod",
          OPENAI_API_KEY_RENOVATE_ENRICHMENT: "sk-legacy-workload",
        },
      ),
    ).toBe(true);
    expect(
      isWebResearchEnabled(
        {},
        { ENVIRONMENT: "production", TEMPORAL_NAMESPACE: "prod" },
      ),
    ).toBe(false);
    expect(
      isWebResearchEnabled(
        { enableWebResearch: false },
        {
          LLM_GATEWAY_URL:
            "http://llm-gateway.llm-gateway.svc.cluster.local:7480",
          LLM_GATEWAY_API_KEY: "gw_fixture_virtualkey",
        },
      ),
    ).toBe(false);
    expect(() =>
      isWebResearchEnabled(
        {},
        {
          LLM_GATEWAY_URL:
            "http://llm-gateway.llm-gateway.svc.cluster.local:7480",
        },
      ),
    ).toThrow("missing LLM_GATEWAY_API_KEY");
  });
});
