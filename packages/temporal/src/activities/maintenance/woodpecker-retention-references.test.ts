import { describe, expect, test } from "vitest";
import { ApplicationFailure } from "@temporalio/common";
import { createDeliveryClient } from "@shepherdjerred/delivery/client";
import {
  artifactPipelineNumber,
  imagePipelineResolver,
  upstreamMirrorVerifier,
} from "./woodpecker-retention/provenance.ts";
import {
  deployedArtifactReferences,
  retentionReferences,
} from "./woodpecker-retention-references.ts";
import {
  retentionTestRepo,
  retentionTestPipeline,
} from "./woodpecker-retention-test-fixtures.ts";

const digest = `@sha256:${"a".repeat(64)}`;
const read =
  (images: string[], apps: unknown[] = []) =>
  (path: string) =>
    Promise.resolve({
      metadata: {},
      items: path.includes("argoproj")
        ? apps
        : path.includes("deployments")
          ? []
          : images.map((image) => ({ spec: { containers: [{ image }] } })),
    });

const chartApplication = (repoURL: string, revision = "2.0.0-1004300") => ({
  metadata: { name: "chart" },
  spec: { source: { repoURL, targetRevision: revision } },
  status: { sync: { revision } },
});

function laterReads(): never {
  throw new Error("Authorization rejection must stop later API reads");
}

describe("Woodpecker default branch references", () => {
  test.each([false, true])(
    "newer PR and failed push pipelines do not displace the successful default-branch push (artifact proven=%s)",
    async (artifactProven) => {
      const activePrHead = "d".repeat(40);
      const mainPushCommit = "a".repeat(40);
      const pipelines = [
        {
          ...retentionTestPipeline,
          number: 53,
          branch: "main",
          status: "success",
          event: "pull_request",
          ref: "refs/pull/6/merge",
          commit: "b".repeat(40),
        },
        {
          ...retentionTestPipeline,
          number: 52,
          branch: "main",
          status: "failure",
          event: "push",
          ref: "refs/heads/main",
          commit: "c".repeat(40),
        },
        {
          ...retentionTestPipeline,
          number: 51,
          branch: "main",
          status: "success",
          event: "push",
          ref: "refs/heads/main",
          commit: mainPushCommit,
        },
      ];
      const result = await retentionReferences(
        retentionTestRepo,
        (path) => {
          const query = new URLSearchParams(path.split("?")[1]);
          return Promise.resolve(
            pipelines
              .filter(
                (pipeline) =>
                  pipeline.branch === query.get("branch") &&
                  pipeline.status === query.get("status") &&
                  (query.get("event") === null ||
                    pipeline.event === query.get("event")),
              )
              .slice(0, Number(query.get("perPage"))),
          );
        },
        () => Promise.resolve([{ head: { sha: activePrHead } }]),
        {
          kubernetes: read(
            artifactProven
              ? ["docker.io/shepherdjerred/worker:2.0.0-1004207"]
              : [],
          ),
        },
      );
      expect(result.heads).toEqual(new Set([activePrHead, mainPushCommit]));
      expect(result.protectAllMain).toBe(!artifactProven);
      expect(result.protectionReasons).toEqual(
        artifactProven
          ? []
          : ["No current Woodpecker-published artifact references were proven"],
      );
    },
  );
});

describe("Woodpecker pipelines for Delivery image pins", () => {
  const artifact = {
    id: "ci/1/4207/image/temporal-worker",
    component: "image:temporal-worker",
    uri: "docker.io/shepherdjerred/temporal-worker",
    kind: "image",
    version: "2.0.0-1004207",
    digest: digest.slice(1),
    serviceId: "temporal-workers",
    buildId: "test-build",
    sourceRevision: "f".repeat(40),
    createdAt: "2026-11-01T12:00:00.000Z",
    origin: { kind: "first-party" },
  };

  function lookup(response: (service: string) => Response) {
    const resolve = imagePipelineResolver(
      createDeliveryClient({
        baseUrl: "http://delivery.test",
        fetch: (url) => {
          const target = new URL(url instanceof Request ? url.url : url);
          expect(target.pathname).toBe("/api/v1/artifacts/qualified-exact");
          const serviceId = target.searchParams.get("serviceId") ?? "";
          expect(Object.fromEntries(target.searchParams)).toEqual({
            component: artifact.component,
            serviceId,
            kind: "image",
            digest: artifact.digest,
            originKind: "first-party",
          });
          return Promise.resolve(response(serviceId));
        },
      }),
    );
    return { resolve, repositoryId: 1 };
  }

  test("protects exact qualified image pipelines and reuses immutable evidence for repeated pins", async () => {
    let calls = 0;
    const source = lookup((service) => {
      expect(service).toBe(artifact.serviceId);
      calls++;
      return Response.json(artifact);
    });
    const images = [
      `${artifact.uri}${digest}`,
      `${artifact.uri}:selected${digest}`,
    ];
    const result = await retentionReferences(
      retentionTestRepo,
      () => Promise.resolve([]),
      () => Promise.resolve([]),
      { kubernetes: read(images), resolve: source.resolve },
    );
    expect(result.protectAllMain).toBe(false);
    expect(result.numbers).toEqual(new Set([4207]));
    expect(calls).toBe(1);
  });

  test("an exact original group-service build protects both published and retained pipelines", async () => {
    const owners: string[] = [];
    const result = await deployedArtifactReferences(
      read([`${artifact.uri}${digest}`]),
      lookup((service) => {
        owners.push(service);
        return service === "temporal"
          ? Response.json({
              ...artifact,
              serviceId: service,
              version: "2.0.0-1004201",
            })
          : Response.json(
              {
                error: {
                  code: "NOT_FOUND",
                  message: "Unavailable",
                  requestId: "test",
                },
              },
              { status: 404 },
            );
      }),
    );
    expect(owners).toEqual(["temporal-workers", "temporal"]);
    expect(result.complete).toBe(true);
    expect(result.numbers).toEqual(new Set([4201, 4207]));
  });

  test("only the exact upstream mirror declared by the catalog bypasses the CI tag check", async () => {
    const repository = "https://charts.tailnet-1a49.ts.net";
    const chart = "minecraft";
    const version = "1.2.3";
    const mirror = upstreamMirrorVerifier(
      createDeliveryClient({
        baseUrl: "http://delivery.test",
        fetch: () =>
          Promise.resolve(
            Response.json({
              ...artifact,
              id: "upstream/fixture",
              component: `chart:${chart}`,
              kind: "chart",
              uri: `${repository}/charts/${chart}-${version}.tgz`,
              version,
              serviceId: "minecraft",
              origin: {
                kind: "upstream",
                name: chart,
                version,
                repository,
                checksum: artifact.digest,
              },
            }),
          ),
      }),
    );
    expect(await mirror("minecraft-tsmc", chart, repository, version)).toBe(
      true,
    );
    expect(await mirror("minecraft-tsmc", chart, repository, "1.2.4")).toBe(
      false,
    );
    expect(
      await mirror("minecraft-tsmc", chart, `${repository}/different`, version),
    ).toBe(false);
    expect(await mirror("unknown", chart, repository, version)).toBe(false);
  });

  test.each([
    { id: "ci/2/4207/image/temporal-worker" },
    { version: "2.0.0-1004208" },
    { serviceId: "other" },
    { component: "image:other" },
    { digest: `sha256:${"b".repeat(64)}` },
    { uri: "docker.io/shepherdjerred/other" },
  ])(
    "inconsistent Delivery identity %o keeps main protected",
    async (invalid) => {
      const result = await deployedArtifactReferences(
        read([`${artifact.uri}${digest}`]),
        lookup(() => Response.json({ ...artifact, ...invalid })),
      );
      expect(result.complete).toBe(false);
      expect(result.numbers.size).toBe(0);
    },
  );

  test("missing qualification fails closed and HTTP failures abort", async () => {
    const images = read([`${artifact.uri}${digest}`]);
    const missing = await deployedArtifactReferences(
      images,
      lookup(() =>
        Response.json(
          {
            error: {
              code: "NOT_FOUND",
              message: "Not qualified",
              requestId: "test",
            },
          },
          { status: 404 },
        ),
      ),
    );
    expect(missing.complete).toBe(false);
    await expect(
      deployedArtifactReferences(
        images,
        lookup(() => Response.json({}, { status: 403 })),
      ),
    ).rejects.toMatchObject({ status: 403 });
  });
});

describe("Woodpecker deployed artifact references", () => {
  test("retains pipeline provenance across the registry transition", async () => {
    const result = await deployedArtifactReferences(
      read([
        "ghcr.io/shepherdjerred/worker:2.0.0-1004207",
        "docker.io/shepherdjerred/worker:2.0.0-1004208",
      ]),
    );
    expect(result.complete).toBe(true);
    expect([...result.numbers].sort((a, b) => a - b)).toEqual([4207, 4208]);
  });
  test.each([403, 404])(
    "GitHub HTTP %s authorization rejection stops reference discovery",
    async (status) => {
      const error = ApplicationFailure.nonRetryable(
        `Retention API rejected GET /repos/shepherdjerred/monorepo/pulls (HTTP ${String(status)})`,
        "RetentionAuthorizationOrContractError",
      );
      await expect(
        retentionReferences(
          retentionTestRepo,
          laterReads,
          () => Promise.reject(error),
          { kubernetes: laterReads },
        ),
      ).rejects.toBe(error);
      expect(error.nonRetryable).toBe(true);
    },
  );
  test("the deployed Kueue scheme-less OCI source is external, without throwing", async () => {
    const result = await deployedArtifactReferences(
      read(
        ["docker.io/shepherdjerred/worker:2.0.0-1004207"],
        [chartApplication("registry.k8s.io/kueue/charts", "0.19.0")],
      ),
    );
    expect(result.complete).toBe(true);
    expect([...result.numbers]).toEqual([4207]);
  });
  test.each([
    ["https://charts.tailnet-1a49.ts.net", undefined],
    ["http://charts.charts.svc.cluster.local:7370", undefined],
    ["https://chartmuseum.tailnet-1a49.ts.net", undefined],
    ["chartmuseum.tailnet-1a49.ts.net/charts", undefined],
    ["oci://chartmuseum.tailnet-1a49.ts.net/charts", undefined],
    ["registry-1.docker.io/shepherdjerred", "charts-bootstrap"],
  ])(
    "first-party repository %s (chart=%s) retains exact chart provenance",
    async (identifier, chart) => {
      const app = chartApplication(identifier);
      const result = await deployedArtifactReferences(
        read(
          [],
          [
            chart === undefined
              ? app
              : {
                  ...app,
                  spec: { source: { ...app.spec.source, chart } },
                },
          ],
        ),
      );
      expect(result.complete).toBe(true);
      expect([...result.numbers]).toEqual([4300]);
    },
  );
  test("host lookalikes are external and cannot prove a first-party pipeline", async () => {
    const result = await deployedArtifactReferences(
      read(
        ["docker.io/shepherdjerred/worker:2.0.0-1004207"],
        [
          chartApplication(
            "chartmuseum.tailnet-1a49.ts.net.example.com/charts",
          ),
        ],
      ),
    );
    expect(result.complete).toBe(true);
    expect([...result.numbers]).toEqual([4207]);
  });
  test.each([
    "https://chartmuseum.tailnet-1a49.ts.net:invalid/charts",
    "https:/chartmuseum.tailnet-1a49.ts.net/charts",
    "chartmuseum.tailnet-1a49.ts.net/bad path",
    "file:///chartmuseum.tailnet-1a49.ts.net/charts",
  ])(
    "invalid repository %s preserves conservative protection with a reason",
    async (identifier) => {
      const result = await deployedArtifactReferences(
        read(
          ["docker.io/shepherdjerred/worker:2.0.0-1004207"],
          [chartApplication(identifier)],
        ),
      );
      expect(result.complete).toBe(false);
      expect(result.protectionReasons).toEqual([
        "Application chart has an invalid repository identifier",
      ]);
      expect([...result.numbers]).toEqual([4207]);
    },
  );
  test("inverts the reviewed publisher offset and rejects unrelated versions", () => {
    expect(artifactPipelineNumber(`2.0.0-1004207${digest}`)).toBe(4207);
    expect(artifactPipelineNumber("~2.0.0-0")).toBeUndefined();
    expect(artifactPipelineNumber("2.0.0-17926")).toBeUndefined();
    expect(artifactPipelineNumber("2.0.0-1000000")).toBeUndefined();
  });
  test("mixed known Buildkite/modern images do not invent Woodpecker references", async () => {
    const result = await deployedArtifactReferences(
      read([
        `docker.io/shepherdjerred/worker:2.0.0-1004207${digest}`,
        `docker.io/shepherdjerred/old:2.0.0-17926${digest}`,
      ]),
    );
    expect(result.complete).toBe(true);
    expect([...result.numbers]).toEqual([4207]);
  });
  test("actual and exact desired chart revisions are both protected; known root aggregator is excluded", async () => {
    const result = await deployedArtifactReferences(
      read(
        [],
        [
          { metadata: { name: "apps" }, spec: {}, status: {} },
          {
            metadata: { name: "temporal" },
            spec: {
              source: {
                repoURL: "https://chartmuseum.tailnet-1a49.ts.net",
                targetRevision: "2.0.0-1004300",
              },
            },
            status: { sync: { revision: "2.0.0-1004207" } },
          },
        ],
      ),
    );
    expect(result.complete).toBe(true);
    expect([...result.numbers]).toEqual([4207, 4300]);
  });
  test("digest-only, ad-hoc and unresolved chart revisions fail closed with visible reasons", async () => {
    const result = await deployedArtifactReferences(
      read(
        [
          "docker.io/shepherdjerred/worker:2.0.0-1004207",
          `docker.io/shepherdjerred/ci-base${digest}`,
          `docker.io/shepherdjerred/the-storm:adhoc-test${digest}`,
        ],
        [
          {
            metadata: { name: "mcp" },
            spec: {
              source: {
                repoURL: "https://chartmuseum.tailnet-1a49.ts.net",
                targetRevision: "~2.0.0-0",
              },
            },
            status: { sync: { revision: "~2.0.0-0" } },
          },
        ],
      ),
    );
    expect(result.complete).toBe(false);
    expect(result.protectionReasons).toHaveLength(3);
    expect(result.protectionReasons.join(" ")).toContain("~2.0.0-0");
  });
  test("an Application missing optional source/status is not misread as a Pod", async () => {
    const result = await deployedArtifactReferences(
      read([], [{ metadata: { name: "unknown" }, spec: {} }]),
    );
    expect(result.complete).toBe(false);
  });
});
