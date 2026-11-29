import { expect, test } from "vitest";
import { useDeliveryFixture } from "#testing/delivery-fixture.ts";
import { registerTestService } from "#testing/services.ts";
import { testExecutor, testOperator, testPublisher } from "#testing/seed.ts";
import { composeAutomatic, liveSet } from "./automatic.ts";
import { reconcileQualifiedReferences } from "./qualified-references.ts";

const context = useDeliveryFixture();
const sourceService = "ci-image-refresh-verifier";
const component = "image:ci-image-refresh-verifier";

async function addOptionalReference() {
  const db = context.cluster.database;
  await registerTestService(db, sourceService);
  await db.service.update({
    where: { id: "arcade" },
    data: {
      components: [
        { name: "server", producer: "first-party" },
        { name: "chart", producer: "first-party" },
        { name: component, producer: "reference", optional: true },
      ],
    },
  });
  await db.service.update({
    where: { id: sourceService },
    data: { components: [{ name: component, producer: "first-party" }] },
  });
  await db.componentReference.create({
    data: {
      serviceId: "arcade",
      component,
      sourceServiceId: sourceService,
      sourceComponent: component,
      mode: "pinned",
    },
  });
}

async function publishVerifier(number: number, digestDigit: string) {
  return context.delivery.publish(
    {
      requestId: `verifier-${String(number)}`,
      serviceId: sourceService,
      sourceRevision: "a".repeat(40),
      ciUrl: `https://ci.example/repos/1/pipeline/${String(number)}`,
      verifiedAt: new Date().toISOString(),
      artifacts: [
        {
          id: `verifier-artifact-${String(number)}`,
          component,
          kind: "image",
          uri: "docker.io/shepherdjerred/ci-base",
          digest: `sha256:${digestDigit.repeat(64)}`,
          version: String(number),
        },
      ],
    },
    testPublisher,
    { repositoryId: 1, pipelineNumber: number },
  );
}

test("an absent optional verifier does not block a release; qualification queues an exact frozen reference", async () => {
  const db = context.cluster.database;
  await addOptionalReference();
  await context.publishVerified(2);
  const before = await liveSet(db, "arcade");
  if (before === null) throw new Error("Expected a baseline set");
  expect(before.entries.some((entry) => entry.component === component)).toBe(
    false,
  );
  const requested = await context.delivery.createDeployment(
    { ...context.input("optional-bootstrap"), versionSetRevisionId: before.id },
    testOperator,
  );
  await context.delivery.cancel(requested.id, testOperator);

  const first = await publishVerifier(100, "c");
  const qualification = await context.delivery.qualify(
    first.buildId,
    "verified",
    testExecutor,
  );
  expect(qualification.status).toBe("verified");
  expect(
    await db.qualifiedReferenceRecompose.count({
      where: { sourceBuildId: first.buildId, state: "pending" },
    }),
  ).toBe(1);
  const result = await reconcileQualifiedReferences(db, 1);
  expect(result).toMatchObject({ processed: 1, waiting: 0 });
  const selected = await liveSet(db, "arcade");
  if (selected === null) throw new Error("Expected reference-bearing set");
  expect(selected.triggerBuildId).toBe(first.buildId);
  expect(
    selected.entries.find((entry) => entry.component === component)?.artifactId,
  ).toBe("verifier-artifact-100");
  const afterRestart = await reconcileQualifiedReferences(db, 1);
  expect(afterRestart.processed).toBe(0);
  const restarted = await liveSet(db, "arcade");
  expect(restarted?.id).toBe(selected.id);

  const next = await publishVerifier(101, "d");
  const nextQualification = await context.delivery.qualify(
    next.buildId,
    "verified",
    testExecutor,
  );
  expect(nextQualification.status).toBe("verified");
  await reconcileQualifiedReferences(db, 1);
  const updated = await liveSet(db, "arcade");
  expect(
    updated?.entries.find((entry) => entry.component === component)?.artifactId,
  ).toBe("verifier-artifact-101");
  const frozen = await db.versionSetEntry.findUniqueOrThrow({
    where: { revisionId_component: { revisionId: selected.id, component } },
  });
  expect(frozen.artifactId).toBe("verifier-artifact-100");
});

test("a reference declared after source qualification is discovered and reconciled", async () => {
  const db = context.cluster.database;
  await registerTestService(db, sourceService);
  await db.service.update({
    where: { id: sourceService },
    data: { components: [{ name: component, producer: "first-party" }] },
  });
  const first = await publishVerifier(100, "c");
  await context.delivery.qualify(first.buildId, "verified", testExecutor);
  await context.publishVerified(2);
  await db.service.update({
    where: { id: "arcade" },
    data: {
      components: [
        { name: "server", producer: "first-party" },
        { name: "chart", producer: "first-party" },
        { name: component, producer: "reference", optional: true },
      ],
    },
  });
  await db.componentReference.create({
    data: {
      serviceId: "arcade",
      component,
      sourceServiceId: sourceService,
      sourceComponent: component,
      mode: "pinned",
    },
  });
  const result = await reconcileQualifiedReferences(db, 1);
  expect(result.processed).toBe(1);
  const selected = await liveSet(db, "arcade");
  expect(
    selected?.entries.find((entry) => entry.component === component)
      ?.artifactId,
  ).toBe("verifier-artifact-100");
});

test("a pending target CI build leaves work durable until it qualifies", async () => {
  const db = context.cluster.database;
  await addOptionalReference();
  const first = await publishVerifier(100, "c");
  await context.delivery.qualify(first.buildId, "verified", testExecutor);
  const pending = await context.delivery.publish(
    {
      requestId: "target-pending",
      serviceId: "arcade",
      sourceRevision: "a".repeat(40),
      ciUrl: "https://ci.example/repos/1/pipeline/101",
      verifiedAt: new Date().toISOString(),
      artifacts: [
        {
          id: "new-arcade-image",
          component: "server",
          kind: "image",
          uri: "docker.io/shepherdjerred/arcade",
          digest: `sha256:${"e".repeat(64)}`,
          version: "2",
        },
      ],
    },
    testPublisher,
    { repositoryId: 1, pipelineNumber: 101 },
  );
  const blocked = await reconcileQualifiedReferences(db, 1);
  expect(blocked).toMatchObject({ processed: 0, waiting: 1 });
  expect(
    await db.qualifiedReferenceRecompose.count({
      where: { sourceBuildId: first.buildId, state: "pending" },
    }),
  ).toBe(1);
  await context.delivery.qualify(pending.buildId, "verified", testExecutor);
  await reconcileQualifiedReferences(db, 1);
  const live = await liveSet(db, "arcade");
  expect(
    live?.entries.find((entry) => entry.component === "server")?.artifactId,
  ).toBe("new-arcade-image");
  expect(
    live?.entries.find((entry) => entry.component === component)?.artifactId,
  ).toBe("verifier-artifact-100");
});

test("a frozen reference must be a verified artifact of its configured source", async () => {
  const db = context.cluster.database;
  await addOptionalReference();
  await context.publishVerified(2);
  const unverified = await publishVerifier(100, "c");
  const attempt = (artifactId: string) =>
    db.$transaction((tx) =>
      composeAutomatic(tx, {
        serviceId: "arcade",
        outputs: { [component]: artifactId },
        orderKey: { major: 101, minor: 1 },
        triggerBuildId: unverified.buildId,
      }),
    );
  await expect(attempt("verifier-artifact-100")).rejects.toThrow(
    "Reference output is not a verified artifact",
  );
  await context.delivery.qualify(unverified.buildId, "verified", testExecutor);
  const spoofed = await context.delivery.publish(
    {
      requestId: "spoofed-reference",
      serviceId: "arcade",
      sourceRevision: "a".repeat(40),
      ciUrl: "https://ci.example/repos/1/pipeline/102",
      verifiedAt: new Date().toISOString(),
      artifacts: [
        {
          id: "spoofed-artifact",
          component,
          kind: "image",
          uri: "docker.io/shepherdjerred/ci-base",
          digest: `sha256:${"d".repeat(64)}`,
          version: "102",
        },
      ],
    },
    testPublisher,
    { repositoryId: 1, pipelineNumber: 102 },
  );
  await db.build.update({
    where: { id: spoofed.buildId },
    data: { status: "verified" },
  });
  await expect(attempt("spoofed-artifact")).rejects.toThrow(
    "Reference output is not a verified artifact",
  );
  const valid = await attempt("verifier-artifact-100");
  expect(valid).not.toBeNull();
});

test("manual recomposition preserves a frozen reference and rejects a target-owned impostor", async () => {
  const db = context.cluster.database;
  await addOptionalReference();
  await context.publishVerified(2);
  const first = await publishVerifier(100, "c");
  await context.delivery.qualify(first.buildId, "verified", testExecutor);
  await reconcileQualifiedReferences(db, 1);
  const base = await liveSet(db, "arcade");
  if (base === null) throw new Error("Expected a reference-bearing baseline");
  const manual = await context.delivery.compose(
    {
      requestId: "preserve-reference",
      serviceId: "arcade",
      baseRevisionId: base.id,
      components: {},
    },
    testPublisher,
  );
  expect(manual.components[component]?.id).toBe("verifier-artifact-100");

  const impostor = await context.delivery.publish(
    {
      requestId: "manual-spoof-build",
      serviceId: "arcade",
      sourceRevision: "a".repeat(40),
      ciUrl: "https://ci.example/repos/1/pipeline/102",
      verifiedAt: new Date().toISOString(),
      artifacts: [
        {
          id: "manual-spoof-artifact",
          component,
          kind: "image",
          uri: "docker.io/shepherdjerred/ci-base",
          digest: `sha256:${"d".repeat(64)}`,
          version: "102",
        },
      ],
    },
    testPublisher,
    { repositoryId: 1, pipelineNumber: 102 },
  );
  await db.build.update({
    where: { id: impostor.buildId },
    data: { status: "verified" },
  });
  await expect(
    context.delivery.compose(
      {
        requestId: "reject-spoof",
        serviceId: "arcade",
        baseRevisionId: base.id,
        components: { [component]: "manual-spoof-artifact" },
      },
      testPublisher,
    ),
  ).rejects.toThrow("Artifact does not belong to service/component");
});
