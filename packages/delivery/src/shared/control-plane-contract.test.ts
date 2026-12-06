import { describe, expect, test } from "vitest";
import { ControlPlaneUpgradeSnapshotSchema } from "./control-plane-contract.ts";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const DIGEST_A = `sha256:${"a".repeat(64)}`;
const DIGEST_B = `sha256:${"b".repeat(64)}`;
const CREATED_AT = "2026-10-17T00:00:00.000Z";

function imageArtifact(
  id: string,
  serviceId: string,
  digest: string,
  sourceRevision: string,
) {
  return {
    id,
    buildId: `${id}-build`,
    serviceId,
    component: "image:temporal-worker",
    kind: "image" as const,
    uri: "docker.io/shepherdjerred/temporal-worker",
    digest,
    version: "2.0.0-1",
    sourceRevision,
    createdAt: CREATED_AT,
    runtimeDigests: [],
    requires: {},
    origin: { kind: "first-party" as const },
  };
}

function chartArtifact(
  id: string,
  buildId: string,
  digest: string,
  sourceRevision: string,
) {
  return {
    id,
    buildId,
    serviceId: "delivery-control-plane",
    component: "chart:delivery-control-plane",
    kind: "chart" as const,
    uri: "https://chartmuseum.tailnet-1a49.ts.net/charts/delivery-control-plane-2.0.0-1.tgz",
    digest,
    version: "2.0.0-1",
    sourceRevision,
    createdAt: CREATED_AT,
    runtimeDigests: [],
    requires: {},
    origin: { kind: "first-party" as const },
  };
}

function snapshotFixture(nextImageServiceId: string) {
  return {
    schema: "delivery-control-plane/v1" as const,
    source: {
      id: "chart-build",
      sourceRevision: SHA_B,
      repositoryId: 1,
      pipelineNumber: 42,
      ciUrl: "https://woodpecker.sjer.red/repos/1/pipeline/42",
    },
    previousArtifact: imageArtifact("prev-image", "temporal", DIGEST_A, SHA_A),
    nextArtifact: imageArtifact(
      "next-image",
      nextImageServiceId,
      DIGEST_B,
      SHA_B,
    ),
    priorChartArtifact: chartArtifact(
      "prior-chart",
      "prior-chart-build",
      DIGEST_A,
      SHA_A,
    ),
    priorSelectionManaged: true,
    chartArtifact: chartArtifact("next-chart", "chart-build", DIGEST_B, SHA_B),
  };
}

describe("ControlPlaneUpgradeSnapshotSchema dual-acceptance", () => {
  test.each(["temporal", "temporal-workers"] as const)(
    "accepts nextArtifact.serviceId %s",
    (serviceId) => {
      const parsed = ControlPlaneUpgradeSnapshotSchema.parse(
        snapshotFixture(serviceId),
      );
      expect(parsed.nextArtifact.serviceId).toBe(serviceId);
    },
  );

  test("rejects foreign nextArtifact.serviceId", () => {
    expect(
      ControlPlaneUpgradeSnapshotSchema.safeParse(snapshotFixture("arcade"))
        .success,
    ).toBe(false);
  });
});
