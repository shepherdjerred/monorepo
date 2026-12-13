import { expect, test } from "vitest";
import { useDeliveryFixture } from "#testing/delivery-fixture.ts";
import { artifact } from "#infrastructure/delivery-data.ts";
import { lock } from "#infrastructure/delivery-records.ts";
import {
  imageRefreshBaselinesStillCurrent,
  lockImageRefreshSelections,
} from "./image-refresh-cas.ts";

const context = useDeliveryFixture();

async function check(createdAt: Date) {
  const database = context.cluster.database;
  const original = await artifact(database, "arcade-image");
  return database.$transaction(async (tx) => {
    const services = await lockImageRefreshSelections(tx, [original]);
    return imageRefreshBaselinesStillCurrent(tx, {
      originals: [original],
      sourcePipeline: 1,
      repositoryId: 1,
      intentCreatedAt: createdAt,
      services,
    });
  });
}

test("retained identical later CI is safe, changed or pending selection is fenced", async () => {
  const database = context.cluster.database;
  const createdAt = new Date();
  const retained = await database.build.create({
    data: {
      id: "later-retained",
      requestId: "later-retained",
      serviceId: "arcade",
      sourceRevision: "b".repeat(40),
      sourceKind: "ci",
      ciUrl: "https://ci.example/repos/1/pipeline/2",
      verifiedAt: new Date(),
      status: "verified",
      repositoryId: 1,
      pipelineNumber: 2,
    },
  });
  await database.buildArtifactSelection.create({
    data: {
      buildId: retained.id,
      component: "server",
      artifactId: "arcade-image",
    },
  });
  expect(await check(createdAt)).toBe(true);
  await database.build.update({
    where: { id: retained.id },
    data: { status: "pending" },
  });
  expect(await check(createdAt)).toBe(false);
  await database.build.update({
    where: { id: retained.id },
    data: { status: "verified" },
  });
  await database.artifact.create({
    data: {
      id: "changed-image",
      buildId: retained.id,
      component: "server",
      kind: "image",
      uri: "docker.io/shepherdjerred/arcade",
      store: "docker-hub",
      digest: `sha256:${"d".repeat(64)}`,
      version: "2",
    },
  });
  await database.buildArtifactSelection.update({
    where: { buildId_component: { buildId: retained.id, component: "server" } },
    data: { artifactId: "changed-image" },
  });
  expect(await check(createdAt)).toBe(false);
});

test("new manual sets and active environment ownership fence refresh", async () => {
  const database = context.cluster.database;
  const createdAt = new Date();
  expect(await check(createdAt)).toBe(true);
  const service = await database.service.findUniqueOrThrow({
    where: { id: "arcade" },
  });
  await database.versionSet.create({
    data: {
      id: "manual-after-freeze",
      serviceId: "arcade",
      revision: 99,
      lineage: service.lineage,
      automatic: false,
    },
  });
  expect(await check(createdAt)).toBe(false);
});

test("a concurrent environment selection is serialized without a lock cycle", async () => {
  const database = context.cluster.database;
  const createdAt = new Date();
  const locked = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  const writer = database.$transaction(async (tx) => {
    await lock(tx, "delivery:claim");
    await lock(tx, "environment:arcade/prod");
    locked.resolve(undefined);
    await release.promise;
    await tx.environment.update({
      where: { id: "arcade/prod" },
      data: { activeDeploymentId: "manual-owner" },
    });
  });
  await locked.promise;
  const checking = check(createdAt);
  release.resolve(undefined);
  await writer;
  expect(await checking).toBe(false);
});
