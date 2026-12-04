import { expect, test } from "vitest";
import { useDeliveryFixture } from "#testing/delivery-fixture.ts";
import { imageRefreshSourceArtifact } from "./image-refresh-baseline.ts";

const context = useDeliveryFixture();
const revision = "a".repeat(40);
const query = {
  serviceId: "arcade",
  component: "image:arcade",
  kind: "image" as const,
};

async function selectedBuild(
  number: number,
  options: {
    status?: "pending" | "verified";
    revision?: string;
    artifactId: string;
    retain?: string;
  },
) {
  const db = context.cluster.database;
  const id = `baseline-build-${String(number)}`;
  await db.build.create({
    data: {
      id,
      requestId: `baseline-request-${String(number)}`,
      serviceId: "arcade",
      sourceRevision: options.revision ?? revision,
      sourceKind: "ci",
      ciUrl: `https://ci.example/repos/1/pipeline/${String(number)}`,
      repositoryId: 1,
      pipelineNumber: number,
      status: options.status ?? "verified",
      verifiedAt: new Date(),
    },
  });
  if (options.retain === undefined)
    await db.artifact.create({
      data: {
        id: options.artifactId,
        buildId: id,
        component: query.component,
        kind: "image",
        uri: "docker.io/shepherdjerred/arcade",
        store: "docker-hub",
        digest: `sha256:${String(number).padStart(64, "0")}`,
        version: "1",
      },
    });
  await db.buildArtifactSelection.create({
    data: {
      buildId: id,
      component: query.component,
      artifactId: options.retain ?? options.artifactId,
    },
  });
}

test("freezes the exact verified source push selection rather than an independently newer artifact", async () => {
  const db = context.cluster.database;
  await selectedBuild(100, { artifactId: "source-image" });
  await selectedBuild(101, {
    artifactId: "newer-image",
    revision: "b".repeat(40),
  });
  const read = imageRefreshSourceArtifact(db, 1);
  const selected = await read(query, 100, revision);
  expect(selected).toMatchObject({
    id: "source-image",
    buildId: "baseline-build-100",
    sourceRevision: revision,
  });
  await expect(read(query, 100, "b".repeat(40))).rejects.toMatchObject({
    code: "PAUSED",
  });
  await expect(
    imageRefreshSourceArtifact(db, 2)(query, 100, revision),
  ).rejects.toMatchObject({ code: "PAUSED" });
});

test("requires both the source selection and its producing build to be verified", async () => {
  const db = context.cluster.database;
  await selectedBuild(100, { artifactId: "pending-image", status: "pending" });
  const read = imageRefreshSourceArtifact(db, 1);
  await expect(read(query, 100, revision)).rejects.toMatchObject({
    code: "PAUSED",
  });
  await expect(read(query, 999, revision)).rejects.toMatchObject({
    code: "PAUSED",
  });
  await selectedBuild(101, { artifactId: "ignored", retain: "pending-image" });
  await expect(read(query, 101, revision)).rejects.toMatchObject({
    code: "PAUSED",
  });
});

test("a source push may retain an older qualified producer without rewriting its provenance", async () => {
  const db = context.cluster.database;
  const originalRevision = "c".repeat(40);
  await selectedBuild(99, {
    artifactId: "older-original",
    revision: originalRevision,
  });
  await selectedBuild(100, { artifactId: "unused", retain: "older-original" });
  const selected = await imageRefreshSourceArtifact(db, 1)(
    query,
    100,
    revision,
  );
  expect(selected).toMatchObject({
    id: "older-original",
    buildId: "baseline-build-99",
    sourceRevision: originalRevision,
  });
});
