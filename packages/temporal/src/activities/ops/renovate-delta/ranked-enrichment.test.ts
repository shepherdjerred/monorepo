import {
  GetObjectCommand,
  NoSuchKey,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";
import {
  RenovateRankingSnapshotSchema,
  type RankedRenovateUpdate,
  type RenovateTarget,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { describe, expect, test } from "vitest";
import { fetchCandidateChangelogEvidence } from "./changelog-fetcher.ts";
import { EMPTY_CLUSTER_SNAPSHOT } from "./cluster-versions.ts";
import {
  runRenovateDeltaEnrichmentPipeline,
  type RenovateDeltaDependencies,
} from "./renovate-delta.ts";
import { EMPTY_REPO_MANIFESTS } from "./repo-pins.ts";
import {
  createS3RenovateDeltaStore,
  readLatestRenovateEnrichment,
  RENOVATE_DELTA_LATEST_INDEX_KEY,
  renovateDeltaItemKey,
  type S3ObjectSender,
} from "./s3-cache.ts";

const NOW = new Date("2026-11-21T22:30:00.000Z");

function target(packageName: string, filePath: string): RenovateTarget {
  return {
    manager: "bun",
    datasource: "npm",
    packageName,
    sourceUrl: "https://github.com/acme/" + packageName,
    filePath,
    currentValue: "^1.1.0",
    currentVersion: "1.1.0",
    installedVersion: "1.2.0",
    targetValue: "^1.3.0",
    targetVersion: "1.3.0",
    currentDigest: null,
    digest: null,
  };
}

function candidate(
  id: string,
  targets: RenovateTarget[],
  needed: boolean,
): RankedRenovateUpdate {
  return {
    id,
    name: id,
    ecosystem: "npm",
    targets,
    urgency: "medium",
    effort: "s",
    needed,
    rationale: "Updates a used dependency.",
    evidenceUrls: [],
    bake: {
      state: "ready",
      latestReleaseAt: "2026-10-21T00:00:00.000Z",
      eligibleAt: "2026-11-20T00:30:00.000Z",
      reason: "Ready",
    },
    blockers: [],
  };
}

function inMemoryStore() {
  const objects = new Map<string, string>();
  const client: S3ObjectSender = {
    send: async (command) => {
      const key = command.input.Key ?? "";
      const etag = objects.has(key) ? "object-etag" : undefined;
      if (command instanceof GetObjectCommand) {
        const body = objects.get(key);
        if (body === undefined) {
          throw new NoSuchKey({ $metadata: {}, message: "NoSuchKey" });
        }
        return { ETag: etag, Body: { transformToString: async () => body } };
      }
      if (command instanceof PutObjectCommand) {
        expect(command.input.IfMatch ?? command.input.IfNoneMatch).toBe(
          etag ?? "*",
        );
        const body = command.input.Body;
        if (typeof body !== "string") throw new TypeError("Input must be JSON");
        objects.set(key, body);
        return {};
      }
      throw new Error("Unsupported command");
    },
  };
  return { store: createS3RenovateDeltaStore({ client }), objects };
}

describe("Aggregate Renovate release range", () => {
  test.each([true, false])(
    "enriches one range with honest coverage (intermediate notes available: %s)",
    async (hasIntermediateNotes) => {
      const { store } = inMemoryStore();
      const source = target("pkg", "packages/pkg/package.json");
      const previous = candidate("minor", [source], true);
      const latest = candidate(
        "major",
        [
          {
            ...source,
            targetValue: "^2.0.0",
            targetVersion: "2.0.0",
          },
        ],
        true,
      );
      const manual = "Upgrade cluster in order.";
      const blocked = candidate(
        "newest",
        [
          {
            ...source,
            targetValue: "^3.0.0",
            targetVersion: "3.0.0",
          },
        ],
        true,
      );
      const snapshot = RenovateRankingSnapshotSchema.parse({
        baseSha: "a".repeat(40),
        scannedAt: NOW.toISOString(),
        coverage: "complete",
        warnings: [],
        candidates: [
          previous,
          { ...latest, blockers: [manual], manualBlockers: [manual] },
          { ...blocked, blockers: ["The target introduces an advisory."] },
        ],
      });
      const prompts: string[] = [];
      await expect(
        runRenovateDeltaEnrichmentPipeline({
          store,
          isFlagEnabled: async () => true,
          readRanking: async () => snapshot,
          loadManifests: async () => EMPTY_REPO_MANIFESTS,
          loadClusterSnapshot: async () => EMPTY_CLUSTER_SNAPSHOT,
          now: () => NOW,
          enableWebResearch: false,
          github: {
            releasesBetweenWithCoverage: async () => ({
              complete: true,
              releases: [
                "3.0.0",
                "2.0.0",
                "1.4.0",
                ...(hasIntermediateNotes ? ["1.3.0"] : []),
              ].map((version) => ({
                tagName: `v${version}`,
                name: `Release ${version}`,
                body: `Unique changes for ${version}.`,
                url: `https://github.com/acme/pkg/releases/tag/v${version}`,
                prerelease: false,
                publishedAt: NOW.toISOString(),
              })),
            }),
            compareCommits: async () => {
              throw new Error(
                "Complete release history should avoid comparisons",
              );
            },
          },
          generateLlmText: async (prompt) => {
            prompts.push(prompt);
            return JSON.stringify({
              summary: "Includes all supported release changes.",
              impactLevel: "low",
              breakingChanges: [],
              highlights: [],
              repoRelevance: "Used by the parser.",
            });
          },
        }),
      ).resolves.toMatchObject({ totalCandidates: 1, synthesizedCount: 1 });
      expect(prompts).toHaveLength(1);
      if (hasIntermediateNotes) {
        expect(prompts[0]).toContain("Unique changes for 1.3.0.");
      } else {
        expect(prompts[0]).not.toContain("Unique changes for 1.3.0.");
      }
      expect(prompts[0]).toContain("Unique changes for 1.4.0.");
      expect(prompts[0]).toContain("Unique changes for 2.0.0.");
      expect(prompts[0]).not.toContain("Unique changes for 3.0.0.");
      const summaries = await readLatestRenovateEnrichment(snapshot, store);
      expect(Object.keys(summaries)).toEqual(["major"]);
      expect(summaries["major"]?.[0]).toMatchObject({
        currentVersion: "1.2.0",
        targetVersion: "2.0.0",
        state: hasIntermediateNotes ? "complete" : "partial",
      });
    },
  );
});

describe("Ranked Renovate summary enrichment", () => {
  test("prioritizes dispatch-ready groups, deduplicates matching ranges, and attaches only to the scanned snapshot", async () => {
    const { store, objects } = inMemoryStore();
    const snapshot = RenovateRankingSnapshotSchema.parse({
      baseSha: "a".repeat(40),
      scannedAt: NOW.toISOString(),
      coverage: "complete",
      warnings: [],
      candidates: [
        candidate(
          "held",
          [target("pkg-held", "packages/held/package.json")],
          false,
        ),
        candidate(
          "ready",
          [
            target("pkg-a", "packages/a/package.json"),
            target("pkg-a", "packages/common/package.json"),
            target("pkg-b", "packages/b/package.json"),
          ],
          true,
        ),
      ],
    });
    const syntheses: string[] = [];
    const inputs = {
      store,
      isFlagEnabled: async () => true,
      readRanking: async () => snapshot,
      loadManifests: async (ref: string) => {
        expect(ref).toBe(snapshot.baseSha);
        return EMPTY_REPO_MANIFESTS;
      },
      loadClusterSnapshot: async () => EMPTY_CLUSTER_SNAPSHOT,
      now: () => NOW,
      maxMissesPerRun: 2,
      github: {
        releasesBetweenWithCoverage: async ({ name }: { name: string }) => ({
          complete: true,
          releases: [
            {
              tagName: "v1.3.0",
              name: "Release",
              body: "Improves parser throughput.",
              url: "https://github.com/acme/" + name + "/releases/tag/v1.3.0",
              prerelease: false,
              publishedAt: NOW.toISOString(),
            },
          ],
        }),
        compareCommits: async () => {
          throw new Error("Complete release history should avoid comparisons");
        },
      },
      generateLlmText: async (prompt: string) => {
        syntheses.push(/"packageName":"([^"]+)"/u.exec(prompt)?.[1] ?? "");
        return JSON.stringify({
          summary: "Improves parser throughput.",
          impactLevel: "low",
          breakingChanges: [],
          highlights: [],
          repoRelevance: "Used by the parser.",
        });
      },
    };

    await expect(
      runRenovateDeltaEnrichmentPipeline(inputs),
    ).resolves.toMatchObject({
      skipped: false,
      synthesizedCount: 2,
      deferredMisses: 1,
      cacheHits: 0,
    });
    expect(syntheses.toSorted()).toEqual(["pkg-a", "pkg-b"]);
    const first = await readLatestRenovateEnrichment(snapshot, store);
    expect(first["held"]?.[0]?.state).toBe("pending");
    expect(first["ready"]).toHaveLength(2);
    expect(first["ready"]?.[0]).toMatchObject({
      packageName: "pkg-a",
      state: "complete",
      currentVersion: "1.2.0",
      delta: { pinnedVersion: "1.1.0", effectiveFromVersion: "1.2.0" },
    });
    expect(
      objects.has(
        renovateDeltaItemKey(first["ready"]?.[0]?.delta?.cacheKey ?? ""),
      ),
    ).toBe(true);

    await expect(
      runRenovateDeltaEnrichmentPipeline({
        ...inputs,
        generateLlmText: () =>
          Promise.reject(new Error("project_spend_limit_exceeded")),
      }),
    ).resolves.toMatchObject({
      synthesizedCount: 0,
      cacheHits: 2,
      deferredMisses: 1,
      providerBudget: {
        code: "project_spend_limit_exceeded",
        deferredResearch: 0,
      },
    });
    const deferred = await readLatestRenovateEnrichment(snapshot, store);
    expect(deferred["held"]?.[0]?.state).toBe("pending");
    expect(deferred["ready"]).toEqual(first["ready"]);

    await expect(
      runRenovateDeltaEnrichmentPipeline(inputs),
    ).resolves.toMatchObject({
      skipped: false,
      synthesizedCount: 1,
      deferredMisses: 0,
      cacheHits: 2,
    });
    expect(syntheses).toContain("pkg-held");
    await store.putLatestIndex({
      baseSha: snapshot.baseSha,
      scannedAt: "2026-11-20T22:30:00.000Z",
      updatedAt: "2026-11-22T22:30:00.000Z",
      byCandidate: {},
    });
    expect(objects.has(RENOVATE_DELTA_LATEST_INDEX_KEY)).toBe(true);
    const afterStaleWrite = await readLatestRenovateEnrichment(snapshot, store);
    expect(afterStaleWrite["held"]?.[0]?.state).toBe("complete");
    // Within 48h, exact matching ranges carry over across a fresh scan.
    const carried = await readLatestRenovateEnrichment(
      {
        ...snapshot,
        scannedAt: "2026-11-22T22:30:00.000Z",
      },
      store,
    );
    expect(carried["ready"]).toHaveLength(2);
    expect(carried["held"]?.[0]?.state).toBe("complete");

    // Beyond 48h, stale index data is not carried over.
    await expect(
      readLatestRenovateEnrichment(
        {
          ...snapshot,
          scannedAt: "2026-11-25T22:30:00.000Z",
        },
        store,
      ),
    ).resolves.toEqual({});
  });
});

describe("Range deduplication and web research stage", () => {
  test("dedupes ranges split on raw currentValue/installedVersion and runs bounded web research on misses", async () => {
    const { store } = inMemoryStore();
    const snapshot = RenovateRankingSnapshotSchema.parse({
      scannedAt: "2026-11-21T22:30:00.000Z",
      baseSha: "b".repeat(40),
      coverage: "complete",
      warnings: [],
      candidates: [
        {
          id: "otel-dedupe",
          name: "@opentelemetry/sdk-node",
          ecosystem: "npm",
          urgency: "medium",
          effort: "s",
          needed: true,
          rationale: "Minor update.",
          evidenceUrls: [],
          bake: {
            state: "ready",
            latestReleaseAt: "2026-10-21T00:00:00.000Z",
            eligibleAt: "2026-11-20T00:00:00.000Z",
            reason: "Aged.",
          },
          blockers: [],
          targets: [
            {
              manager: "bun",
              datasource: "npm",
              packageName: "@opentelemetry/sdk-node",
              filePath: "packages/a/package.json",
              currentValue: "^0.300.0",
              currentVersion: "0.300.0",
              installedVersion: "0.300.0",
              targetValue: "^0.301.1",
              targetVersion: "0.301.1",
              digest: null,
              updateType: "minor",
            },
            {
              manager: "bun",
              datasource: "npm",
              packageName: "@opentelemetry/sdk-node",
              filePath: "packages/b/package.json",
              currentValue: "0.300.0",
              currentVersion: "0.300.0",
              installedVersion: null,
              targetValue: "0.301.1",
              targetVersion: "0.301.1",
              digest: null,
              updateType: "minor",
            },
          ],
        },
      ],
    });
    let researchCalls = 0;
    const deps = {
      isFlagEnabled: () => Promise.resolve(true),
      readRanking: () => Promise.resolve(snapshot),
      loadManifests: () => Promise.resolve(EMPTY_REPO_MANIFESTS),
      loadClusterSnapshot: () => Promise.resolve(EMPTY_CLUSTER_SNAPSHOT),
      store,
      now: () => new Date("2026-11-21T22:30:00.000Z"),
      github: {
        releasesBetweenWithCoverage: () =>
          Promise.resolve({ releases: [], complete: true }),
        compareCommits: () => Promise.reject(new Error("no tags")),
      },
      fetchImpl: (url) => {
        if (String(url).includes("opentelemetry.io/blog/v0-301-1")) {
          return Promise.resolve(
            new Response(
              "<html><body><h1>OpenTelemetry JS 0.301.1</h1><p>OpenTelemetry SDK Node 0.301.1 fixes OTLP exporter batch flushing and improves resource attribute caching for production Node and Bun runtimes.</p></body></html>",
              { status: 200, headers: { "content-type": "text/html" } },
            ),
          );
        }
        return Promise.resolve(new Response("not found", { status: 404 }));
      },
      researchLlm: () => {
        researchCalls += 1;
        return Promise.resolve({
          proposal: {
            verdict: "found",
            rationale: "Found official OpenTelemetry release announcement.",
            proposedUrls: ["https://opentelemetry.io/blog/v0-301-1"],
            bestLinks: [
              {
                kind: "announcement",
                label: "OpenTelemetry 0.301.1 announcement",
                url: "https://opentelemetry.io/blog/v0-301-1",
              },
            ],
          },
          searchedSources: ["https://opentelemetry.io/blog/v0-301-1"],
        });
      },
      generateLlmText: () =>
        Promise.resolve(
          JSON.stringify({
            headline:
              "Fixes OTLP batch flushing and caches resource attributes",
            summary:
              "OpenTelemetry SDK Node 0.301.1 resolves OTLP exporter batch flush bugs and caches resource attributes.",
            impactLevel: "low",
            breakingChanges: [],
            migrationNotes: [],
            categorizedHighlights: [
              { category: "fix", text: "Fixes OTLP exporter batch flushing." },
            ],
            highlights: ["Fixes OTLP exporter batch flushing."],
            repoRelevance: "Used by packages/a and packages/b.",
          }),
        ),
    } satisfies RenovateDeltaDependencies;

    await expect(
      runRenovateDeltaEnrichmentPipeline({
        ...deps,
        researchLlm: () =>
          Promise.reject(new Error("credit_balance_exhausted")),
      }),
    ).resolves.toMatchObject({
      researchedCount: 0,
      providerBudget: { code: "credit_balance_exhausted", deferredResearch: 1 },
    });
    const result = await runRenovateDeltaEnrichmentPipeline(deps);

    expect(result).toMatchObject({
      skipped: false,
      totalCandidates: 1,
      researchedCount: 1,
    });
    expect(researchCalls).toBe(1);
    const enriched = await readLatestRenovateEnrichment(snapshot, store);
    expect(enriched["otel-dedupe"]).toHaveLength(1);
    expect(enriched["otel-dedupe"]?.[0]).toMatchObject({
      state: "complete",
      reason: "notes-found",
      delta: {
        evidenceSource: "official-announcement",
        headline: "Fixes OTLP batch flushing and caches resource attributes",
      },
    });
  });
});

describe("Legacy enrichment during cache refresh", () => {
  test("keeps a v1 range visible until that range gets new evidence", async () => {
    const { store } = inMemoryStore();
    const snapshot = RenovateRankingSnapshotSchema.parse({
      baseSha: "a".repeat(40),
      scannedAt: NOW.toISOString(),
      coverage: "complete",
      warnings: [],
      candidates: [candidate("group", [target("pkg", "package.json")], true)],
    });
    // Key already written by v1 for the fixture's exact package, pin and range.
    const legacyKey =
      "99752b2f8f1b4320c8713b087604b37ee845b4e67b50a9cb3db0ad9fcbe9f55d";
    const legacy = {
      key: legacyKey,
      checkedAt: "2026-11-20T22:30:00.000Z",
      summary: {
        packageName: "pkg",
        state: "complete" as const,
        delta: {
          cacheKey: legacyKey,
          generatedAt: "2026-11-20T22:30:00.000Z",
          pinnedVersion: "1.1.0",
          effectiveFromVersion: "1.2.0",
          targetVersion: "1.3.0",
          runningVersion: null,
          versionsBehindCount: 1,
          summary: "Release page links to changelog.",
          impactLevel: "low" as const,
          breakingChanges: [],
          highlights: [],
          repoRelevance: "Used by the parser.",
          evidenceSource: "github-releases" as const,
          releaseUrls: ["https://github.com/acme/pkg/releases/tag/v1.3.0"],
        },
      },
    };
    await store.putItem(legacy);
    await store.putLatestIndex({
      baseSha: snapshot.baseSha,
      scannedAt: snapshot.scannedAt,
      updatedAt: legacy.checkedAt,
      byCandidate: { group: [legacy] },
    });
    const inputs = {
      store,
      isFlagEnabled: async () => true,
      readRanking: async () => snapshot,
      loadManifests: async () => EMPTY_REPO_MANIFESTS,
      loadClusterSnapshot: async () => EMPTY_CLUSTER_SNAPSHOT,
      now: () => NOW,
      enableWebResearch: false,
      fetchImpl: async () => new Response(null, { status: 404 }),
      github: {
        releasesBetweenWithCoverage: async () => ({
          complete: true,
          releases: [
            {
              tagName: "v1.3.0",
              name: "Release",
              body: "Improves parser throughput.",
              url: "https://github.com/acme/pkg/releases/tag/v1.3.0",
              prerelease: false,
              publishedAt: NOW.toISOString(),
            },
          ],
        }),
        compareCommits: async () => {
          throw new Error("Complete evidence should avoid comparisons");
        },
      },
      generateLlmText: async () =>
        JSON.stringify({
          summary: "Improves parser throughput.",
          impactLevel: "low",
          breakingChanges: [],
          highlights: [],
          repoRelevance: "Used by the parser.",
        }),
    };
    await expect(
      runRenovateDeltaEnrichmentPipeline({ ...inputs, maxMissesPerRun: 0 }),
    ).resolves.toMatchObject({
      synthesizedCount: 0,
      deferredMisses: 1,
      cacheHits: 0,
    });
    const deferred = await readLatestRenovateEnrichment(snapshot, store);
    expect(deferred["group"]?.[0]?.delta).toEqual(legacy.summary.delta);

    await expect(
      runRenovateDeltaEnrichmentPipeline({ ...inputs, maxMissesPerRun: 1 }),
    ).resolves.toMatchObject({
      synthesizedCount: 1,
      deferredMisses: 0,
      cacheHits: 0,
    });
    const refreshed = await readLatestRenovateEnrichment(snapshot, store);
    expect(refreshed["group"]?.[0]?.delta?.summary).toBe(
      "Improves parser throughput.",
    );
    expect(refreshed["group"]?.[0]?.delta?.cacheKey).not.toBe(legacyKey);
  });
});

describe("Deferred upstream research", () => {
  test.each([false, true])(
    "researches a complete noisy range later and remembers the attempt (announcement available: %s)",
    async (hasAnnouncement) => {
      const { store } = inMemoryStore();
      const announcement = {
        kind: "announcement" as const,
        label: "Release announcement",
        url: "https://bun.sh/blog/bun-v1.3",
      };
      const snapshot = RenovateRankingSnapshotSchema.parse({
        baseSha: "d".repeat(40),
        scannedAt: NOW.toISOString(),
        coverage: "complete",
        warnings: [],
        candidates: [
          candidate(
            "noisy",
            [{ ...target("pkg", "package.json"), updateType: "minor" }],
            true,
          ),
        ],
      });
      let readCount = 0;
      let researchCount = 0;
      const deps = {
        store,
        isFlagEnabled: async () => true,
        readRanking: async () => snapshot,
        loadManifests: async () => EMPTY_REPO_MANIFESTS,
        loadClusterSnapshot: async () => EMPTY_CLUSTER_SNAPSHOT,
        fetchImpl: async (input: Parameters<Fetch>[0]) =>
          String(input) === announcement.url
            ? new Response(
                "Version 1.3.0 improves parser retries and records actionable diagnostics after an interrupted request. This release also preserves prior parser behavior.",
              )
            : new Response(null, { status: 404 }),
        github: {
          releasesBetweenWithCoverage: async () => {
            readCount += 1;
            return {
              complete: true,
              releases: [
                {
                  tagName: "v1.3.0",
                  name: "Release",
                  body:
                    "## What's Changed\n" +
                    "* Improve parser retries by @acme in https://github.com/remix-run/react-router/pull/15913\n".repeat(
                      400,
                    ),
                  url: "https://github.com/acme/pkg/releases/tag/v1.3.0",
                  prerelease: false,
                  publishedAt: NOW.toISOString(),
                },
              ],
            };
          },
          compareCommits: async () => {
            throw new Error("Complete evidence should avoid comparisons");
          },
        },
        generateLlmText: async () =>
          JSON.stringify({
            summary: "Improves parser retries.",
            impactLevel: "low",
            breakingChanges: [],
            highlights: [],
            repoRelevance: "Used by the parser.",
          }),
        researchLlm: async () => {
          researchCount += 1;
          if (hasAnnouncement) {
            return {
              proposal: {
                verdict: "found" as const,
                rationale: "Found the official release announcement.",
                proposedUrls: [announcement.url],
                bestLinks: [announcement],
              },
              searchedSources: [announcement.url],
            };
          }
          return {
            proposal: {
              verdict: "no-notes-published" as const,
              rationale: "No separate announcement.",
              proposedUrls: [],
              bestLinks: [],
            },
            searchedSources: [],
          };
        },
      };
      await expect(
        runRenovateDeltaEnrichmentPipeline({
          ...deps,
          now: () => NOW,
          maxWebResearchPerRun: 0,
        }),
      ).resolves.toMatchObject({ synthesizedCount: 1, researchedCount: 0 });
      expect(researchCount).toBe(0);

      await expect(
        runRenovateDeltaEnrichmentPipeline({
          ...deps,
          now: () => new Date(NOW.getTime() + 60_000),
        }),
      ).resolves.toMatchObject({ cacheHits: 1, researchedCount: 1 });
      expect(researchCount).toBe(1);
      expect(readCount).toBe(2);
      const index = await store.getLatestIndex();
      const cached = index?.byCandidate["noisy"]?.[0];
      expect(cached?.summary).toMatchObject({
        state: "complete",
        reason: "truncated",
        delta: {
          summary: "Improves parser retries.",
          evidenceSource: hasAnnouncement
            ? "official-announcement"
            : "github-releases",
        },
      });
      expect(cached?.summary.delta?.attempts).toContainEqual(
        expect.objectContaining({
          source: "web-research",
          outcome: hasAnnouncement ? "hit" : "miss",
        }),
      );

      await expect(
        runRenovateDeltaEnrichmentPipeline({
          ...deps,
          now: () => new Date(NOW.getTime() + 120_000),
        }),
      ).resolves.toMatchObject({ cacheHits: 1, researchedCount: 0 });
      expect(researchCount).toBe(1);
      expect(readCount).toBe(2);
    },
  );
});

describe("Digest-only updates", () => {
  test("an OCI digest-only change does not reuse the tag's release notes", async () => {
    const evidence = await fetchCandidateChangelogEvidence({
      candidate: {
        packageName: "example",
        sourceUrl: "https://github.com/acme/example",
        ecosystem: "docker",
        currentDigest: "sha256:old",
        targetDigest: "sha256:new",
        updateType: "digest",
        cacheKey: "test",
        targetVersion: "1.0.0",
        runningVersion: null,
        pinnedVersion: "1.0.0",
        effectiveFromVersion: "1.0.0",
        consumers: [],
      },
      github: {
        releasesBetweenWithCoverage: async () => {
          throw new Error("Digest-only changes have no tag release range");
        },
        compareCommits: async () => {
          throw new Error("OCI digests are not Git refs");
        },
      },
    });
    expect(evidence).toMatchObject({
      evidenceSource: "none",
      complete: false,
      reason: "digest-only",
    });
  });

  test("a floating non-semver Docker tag digest update (e.g. latest) is classified as digest-only", async () => {
    const evidence = await fetchCandidateChangelogEvidence({
      candidate: {
        packageName: "library/alpine",
        ecosystem: "docker",
        currentDigest: "sha256:old",
        targetDigest: "sha256:new",
        updateType: "digest",
        cacheKey: "alpine-latest-digest",
        targetVersion: "latest",
        runningVersion: null,
        pinnedVersion: "latest",
        effectiveFromVersion: null,
        consumers: ["packages/version-catalog/src/catalog.json"],
      },
      enableOfficialNotesDiscovery: false,
      github: {
        releasesBetweenWithCoverage: async () => {
          throw new Error("Digest-only changes have no tag release range");
        },
        compareCommits: async () => {
          throw new Error("OCI digests are not Git refs");
        },
      },
    });
    expect(evidence).toMatchObject({
      evidenceSource: "none",
      complete: false,
      reason: "digest-only",
    });
  });
});
