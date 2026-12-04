import { expect, test } from "vitest";
import { useDeliveryFixture } from "#testing/delivery-fixture.ts";
import { controlPlaneArtifact } from "#infrastructure/control-plane/policy.ts";
import { workerObservationArtifact } from "#infrastructure/worker-pool/observed.ts";
import { testPublisher } from "#testing/seed.ts";

const context = useDeliveryFixture();

test("only a verified, settled, intent-bound refresh is accepted as Temporal worker provenance", async () => {
  const db = context.cluster.database;
  const intentId = "00000000-0000-4000-8000-000000000001";
  const revision = "a".repeat(40);
  const sourceCiUrl = "https://ci.example/repos/1/pipeline/10";
  await db.imageRefreshIntent.create({
    data: {
      id: intentId,
      serviceId: "temporal",
      sourceRevision: revision,
      sourceCiUrl,
      sourcePipelineNumber: 10,
      runnerImage: `docker.io/shepherdjerred/ci-base@sha256:${"c".repeat(64)}`,
      catalogV2: false,
      originalArtifacts: [],
      targets: ["temporal-worker"],
      state: "bound",
      requestedBy: "executor",
      jobUid: "job",
      attestedPodUid: "pod",
    },
  });
  await db.build.create({
    data: {
      id: "refresh-build",
      requestId: "refresh-request",
      serviceId: "temporal",
      sourceRevision: revision,
      sourceKind: "image-refresh",
      status: "verified",
      verifiedAt: new Date(),
      repositoryId: 1,
      pipelineNumber: 10,
      imageRefreshIntentId: intentId,
      artifacts: {
        create: [
          {
            id: "refresh-worker",
            component: "image:temporal-worker",
            kind: "image",
            uri: "docker.io/shepherdjerred/temporal-worker",
            store: "docker-hub",
            digest: `sha256:${"d".repeat(64)}`,
            runtimeDigests: [`sha256:${"e".repeat(64)}`],
            version: "1",
          },
        ],
      },
    },
  });
  await expect(
    workerObservationArtifact(db, "refresh-worker", 1),
  ).rejects.toThrow("provenance");
  await db.imageRefreshIntent.update({
    where: { id: intentId },
    data: { state: "succeeded" },
  });
  const observed = await workerObservationArtifact(db, "refresh-worker", 1);
  expect(observed.id).toBe("refresh-worker");
  const control = await db.$transaction((tx) =>
    controlPlaneArtifact(tx, "refresh-worker", "image", 1),
  );
  expect(control.source).toMatchObject({
    sourceRevision: revision,
    ciUrl: sourceCiUrl,
    pipelineNumber: 10,
  });
  await expect(
    workerObservationArtifact(db, "refresh-worker", 2),
  ).rejects.toThrow("provenance");
  await expect(
    db.$transaction((tx) =>
      controlPlaneArtifact(tx, "refresh-worker", "image", 2),
    ),
  ).rejects.toThrow("canonical repository");
  await expect(
    context.delivery.publish(
      {
        requestId: "other-repo-retention",
        serviceId: "temporal",
        sourceRevision: revision,
        ciUrl: "https://ci.example/repos/2/pipeline/11",
        verifiedAt: new Date().toISOString(),
        artifacts: [],
        retainedArtifactIds: ["refresh-worker"],
      },
      testPublisher,
      { repositoryId: 2, pipelineNumber: 11 },
    ),
  ).rejects.toThrow("canonical repository");
  await db.imageRefreshIntent.update({
    where: { id: intentId },
    data: { sourceRevision: "b".repeat(40) },
  });
  await expect(
    workerObservationArtifact(db, "refresh-worker", 1),
  ).rejects.toThrow("provenance");
  await expect(
    db.$transaction((tx) =>
      controlPlaneArtifact(tx, "refresh-worker", "image", 1),
    ),
  ).rejects.toThrow("canonical repository");
});
