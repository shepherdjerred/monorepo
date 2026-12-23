import { describe, expect, test } from "vitest";
import {
  WorkerHostSpecificationSchema,
  WorkerPoolSnapshotSchema,
  retiringWorkerIdsOf,
  workerHostSpecification,
  type WorkerVersion,
} from "./worker-contract.ts";

const digest = `sha256:${"a".repeat(64)}`;
function version(id: string, buildId: string, replicas: 0 | 1): WorkerVersion {
  return {
    id,
    environmentId: "temporal-workers/prod",
    buildId,
    artifactId: `artifact-${id}`,
    artifactBuildId: `build-${id}`,
    sourceRevision: buildId,
    image: `docker.io/shepherdjerred/temporal-worker@${digest}`,
    digest,
    runtimeDigests: [],
    introducedByDeploymentId: "deployment-1",
    host: workerHostSpecification("central"),
    replicas,
    generation: 0,
    retiredAt: replicas === 0 ? "2026-12-23T00:00:00.000Z" : null,
  };
}
const candidate = version("worker-c", "c".repeat(40), 1);
const hostA = version("worker-a", "a".repeat(40), 0);
const hostB = version("worker-b", "b".repeat(40), 0);
function snapshot(overrides: Record<string, unknown>) {
  return {
    schema: "delivery-worker-pool/v1",
    environmentId: "temporal-workers/prod",
    environmentGeneration: 1,
    target: "central",
    candidateBuildId: candidate.buildId,
    restoredFromDeploymentId: null,
    workerOperation: "retire",
    retiringWorkerId: hostA.id,
    versions: [candidate, hostA, hostB],
    ...overrides,
  };
}

describe("WorkerHostSpecificationSchema central dual-acceptance", () => {
  test("workerHostSpecification('central') targets application 'temporal-workers' after split", () => {
    expect(workerHostSpecification("central").application).toBe(
      "temporal-workers",
    );
  });

  test.each(["temporal", "temporal-workers"] as const)(
    "accepts central-workflows host specification with application %s",
    (application) => {
      const host = WorkerHostSpecificationSchema.parse({
        ...workerHostSpecification("central"),
        application,
      });
      expect(host.application).toBe(application);
    },
  );

  test("rejects foreign application names for central-workflows", () => {
    expect(
      WorkerHostSpecificationSchema.safeParse({
        ...workerHostSpecification("central"),
        application: "arcade",
      }).success,
    ).toBe(false);
  });
});

describe("WorkerPoolSnapshotSchema retiring set", () => {
  test("a legacy singular retirement parses and derives its one-host set", () => {
    const parsed = WorkerPoolSnapshotSchema.parse(snapshot({}));
    // No new field is emitted for a legacy snapshot, so its rendered and
    // stored bytes stay exactly what the old contract produced.
    expect(parsed.retiringWorkerIds).toBeUndefined();
    expect(retiringWorkerIdsOf(parsed)).toEqual([hostA.id]);
  });

  test("a batch retirement parses when retiringWorkerId mirrors the first host", () => {
    const parsed = WorkerPoolSnapshotSchema.parse(
      snapshot({ retiringWorkerIds: [hostA.id, hostB.id] }),
    );
    expect(retiringWorkerIdsOf(parsed)).toEqual([hostA.id, hostB.id]);
  });

  test("rejects a batch whose legacy mirror names another host", () => {
    expect(
      WorkerPoolSnapshotSchema.safeParse(
        snapshot({
          retiringWorkerId: hostB.id,
          retiringWorkerIds: [hostA.id, hostB.id],
        }),
      ).success,
    ).toBe(false);
  });

  test("rejects a retirement with no retiring host", () => {
    expect(
      WorkerPoolSnapshotSchema.safeParse(
        snapshot({ retiringWorkerId: null, retiringWorkerIds: [] }),
      ).success,
    ).toBe(false);
  });

  test("rejects a non-retirement carrying a retiring set", () => {
    expect(
      WorkerPoolSnapshotSchema.safeParse(
        snapshot({
          workerOperation: "rollout",
          retiringWorkerIds: [hostA.id],
        }),
      ).success,
    ).toBe(false);
  });
});
