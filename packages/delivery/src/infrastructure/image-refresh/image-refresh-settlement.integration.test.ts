import { expect, test } from "vitest";
import { useDeliveryFixture } from "#testing/delivery-fixture.ts";
import { testExecutor, testOperator, testPublisher } from "#testing/seed.ts";
import {
  composeGuardedImageRefresh,
  composeVerifiedBuild,
} from "#infrastructure/composition/verified-build.ts";
import { liveSet } from "#infrastructure/composition/automatic.ts";
import { settleImageRefresh } from "./image-refresh-settlement.ts";
import {
  createImageRefreshVerifier,
  StaleImageRefreshSource,
} from "./image-refresh-verifier.ts";
import { createImageRefreshFreeze } from "./image-refresh-freeze.ts";
import { lock } from "#infrastructure/delivery-records.ts";
import {
  bindImageRefreshJob,
  createImageRefreshIntent,
} from "./image-refresh-intents.ts";
import { imageRefreshSourceArtifact } from "./image-refresh-baseline.ts";
import { recoverTerminalImageRefresh } from "./image-refresh-terminal-recovery.ts";
import {
  ImageRefreshPolicyMismatch,
  verifyFrozenImageRefreshPolicy,
} from "./image-refresh-source-policy.ts";

const context = useDeliveryFixture();
const requestId = "00000000-0000-4000-8000-000000000001";
const source = "a".repeat(40);
const originalDigest = `sha256:${"b".repeat(64)}`;
const refreshedDigest = `sha256:${"d".repeat(64)}`;
const scan = {
  image: "shepherdjerred/arcade",
  digest: refreshedDigest,
  platform: "linux/amd64" as const,
  osDetected: true,
  high: 2,
  critical: 0,
};

async function createCiBuild(
  number: number,
  artifactId: string,
  status: "pending" | "verified",
  options: { createArtifact?: boolean; digest?: string } = {},
) {
  const db = context.cluster.database;
  const id = `ci-build-${String(number)}`;
  const build = await db.build.create({
    data: {
      id,
      requestId: `ci-request-${String(number)}`,
      serviceId: "arcade",
      sourceRevision: source,
      sourceKind: "ci",
      ciUrl: `https://ci.example/repos/1/pipeline/${String(number)}`,
      repositoryId: 1,
      pipelineNumber: number,
      status,
      verifiedAt: new Date(),
    },
  });
  if (options.createArtifact === true)
    await db.artifact.create({
      data: {
        id: artifactId,
        buildId: id,
        component: "image:arcade",
        kind: "image",
        uri: "docker.io/shepherdjerred/arcade",
        store: "docker-hub",
        digest: options.digest ?? originalDigest,
        version: "1",
      },
    });
  await db.buildArtifactSelection.create({
    data: { buildId: id, component: "image:arcade", artifactId },
  });
  return build;
}

async function setup() {
  const db = context.cluster.database;
  const sourceBuild = await createCiBuild(100, "original-image", "verified", {
    createArtifact: true,
  });
  const baseline = await db.$transaction((tx) =>
    composeVerifiedBuild(tx, sourceBuild),
  );
  if (baseline === null) throw new Error("Expected source baseline");
  await db.environment.update({
    where: { id: context.fixture.environment.id },
    data: {
      acceptedVersionSetRevisionId: baseline.id,
      desiredVersionSetRevisionId: baseline.id,
      observedVersionSetRevisionId: baseline.id,
    },
  });
  const artifact = await db.artifact.findUniqueOrThrow({
    where: { id: "original-image" },
  });
  const original = {
    id: artifact.id,
    buildId: sourceBuild.id,
    component: artifact.component,
    kind: "image" as const,
    uri: artifact.uri,
    digest: artifact.digest,
    runtimeDigests: artifact.runtimeDigests,
    requires: {},
    version: artifact.version,
    origin: { kind: "first-party" as const },
    serviceId: "arcade",
    sourceRevision: source,
    createdAt: artifact.createdAt.toISOString(),
  };
  await db.imageRefreshIntent.create({
    data: {
      id: requestId,
      serviceId: "arcade",
      sourceRevision: source,
      sourceCiUrl: "https://ci.example/repos/1/pipeline/100",
      sourcePipelineNumber: 100,
      runnerImage: `docker.io/shepherdjerred/ci-base@sha256:${"c".repeat(64)}`,
      originalArtifacts: [original],
      targets: ["arcade"],
      state: "bound",
      requestedBy: testExecutor.id,
      jobUid: "job",
      attestedPodUid: "pod",
    },
  });
  const input = {
    database: db,
    requestId,
    actor: testExecutor,
    repositoryId: 1,
    observe: () =>
      Promise.resolve({
        receipt: {
          requestId,
          sourceRevision: source,
          targets: ["arcade"],
          digests: { "shepherdjerred/arcade": refreshedDigest },
          retained: [],
          osScans: [scan],
        },
        runtimeDigests: { "shepherdjerred/arcade": [originalDigest] },
      }),
  };
  return { db, baseline, input };
}

test("settles atomically, stores scan evidence and preserves original push provenance", async () => {
  const { db, input } = await setup();
  await expect(
    settleImageRefresh({
      ...input,
      observe: () => Promise.reject(new Error("Registry unavailable")),
    }),
  ).rejects.toThrow("Registry unavailable");
  const bound = await db.imageRefreshIntent.findUniqueOrThrow({
    where: { id: requestId },
  });
  expect(bound.state).toBe("bound");
  const settled = await settleImageRefresh(input);
  expect(settled.state).toBe("succeeded");
  await expect(settleImageRefresh(input)).resolves.toMatchObject({
    state: "succeeded",
  });
  expect(
    await db.build.count({ where: { imageRefreshIntentId: requestId } }),
  ).toBe(1);
  const stored = await db.imageRefreshIntent.findUniqueOrThrow({
    where: { id: requestId },
  });
  expect(stored.scanReport).toEqual([scan]);
  const published = await db.artifact.findFirstOrThrow({
    where: { build: { imageRefreshIntentId: requestId } },
    include: { build: true },
  });
  expect(published).toMatchObject({
    digest: refreshedDigest,
    runtimeDigests: [originalDigest],
    build: { sourceRevision: source, pipelineNumber: 100 },
  });
});

test("a newer verified push retaining the identical source artifact does not block refresh", async () => {
  const { db, input } = await setup();
  const later = await createCiBuild(101, "original-image", "verified");
  await db.$transaction((tx) => composeVerifiedBuild(tx, later));
  await expect(settleImageRefresh(input)).resolves.toMatchObject({
    state: "succeeded",
  });
  const live = await liveSet(db, "arcade");
  const image = live?.entries.find(
    (entry) => entry.component === "image:arcade",
  );
  expect(image?.artifactId).not.toBe("original-image");
  expect(image?.artifactId).toBeDefined();
});

test("verified ancestor admission freezes source selection and composes after a later identical retention", async () => {
  const { db, input } = await setup();
  await db.imageRefreshIntent.delete({ where: { id: requestId } });
  const head = "b".repeat(40);
  const verifier = createImageRefreshVerifier({
    origin: "https://ci.example",
    repositoryId: 1,
    ciToken: "ci-test",
    githubToken: "github-test",
    allowVerifiedAncestor: true,
    fetch: (url) => {
      const address =
        typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      if (address.includes("/compare/"))
        return Promise.resolve(
          Response.json({
            status: "ahead",
            base_commit: { sha: source },
            merge_base_commit: { sha: source },
            ahead_by: 1,
            behind_by: 0,
            total_commits: 1,
            commits: [{ sha: head }],
          }),
        );
      if (address.startsWith("https://api.github.com/"))
        return Promise.resolve(Response.json({ sha: head }));
      return Promise.resolve(
        Response.json({
          number: 100,
          commit: source,
          message: "test",
          author: "test",
          branch: "main",
          ref: "refs/heads/main",
          event: "push",
          status: "success",
          finished: 123,
          workflows: ["verify", "images", "helm-push", "delivery-publish"].map(
            (name) => ({ name, state: "success" }),
          ),
        }),
      );
    },
  });
  const freeze = createImageRefreshFreeze({
    sourceArtifact: imageRefreshSourceArtifact(db, 1),
    repositoryId: 1,
    ciOrigin: "https://ci.example",
    approvedRunnerImage: `docker.io/shepherdjerred/ci-base@sha256:${"c".repeat(64)}`,
    verifiedSourcePolicy: () =>
      Promise.resolve({
        targets: ["arcade"],
        owners: {
          image: () => "arcade",
          imageActive: () => true,
          chart: (name: string) => name,
          owns: () => true,
        },
      }),
    verifySource: verifier.source,
  });
  const request = {
    requestId,
    serviceId: "arcade",
    sourceRevision: source,
    sourceCiUrl: "https://ci.example/repos/1/pipeline/100",
  };
  const created = await createImageRefreshIntent(
    db,
    request,
    testExecutor.id,
    verifier.source,
    freeze,
  );
  expect(created.originalArtifacts).toMatchObject([{ id: "original-image" }]);
  await bindImageRefreshJob(
    db,
    requestId,
    {
      requestId,
      namespace: "delivery-image-refresh-jobs",
      name: "job",
      uid: "job",
      specFingerprint: "fingerprint",
    },
    testExecutor.id,
    () => Promise.resolve(),
  );
  await db.imageRefreshIntent.update({
    where: { id: requestId },
    data: { attestedPodUid: "pod" },
  });
  const later = await createCiBuild(101, "original-image", "verified");
  await db.$transaction((tx) => composeVerifiedBuild(tx, later));
  await expect(settleImageRefresh(input)).resolves.toMatchObject({
    state: "succeeded",
    sourceRevision: source,
    sourcePipelineNumber: 100,
  });
  const live = await liveSet(db, "arcade");
  expect(
    live?.entries.find((entry) => entry.component === "image:arcade")
      ?.artifactId,
  ).not.toBe("original-image");
});

test("a newer verified push selecting a different image supersedes the refresh", async () => {
  const { db, input } = await setup();
  const later = await createCiBuild(101, "newer-image", "verified", {
    createArtifact: true,
    digest: `sha256:${"e".repeat(64)}`,
  });
  await db.$transaction((tx) => composeVerifiedBuild(tx, later));
  await expect(settleImageRefresh(input)).resolves.toMatchObject({
    state: "superseded",
  });
  expect(
    await db.build.count({ where: { imageRefreshIntentId: requestId } }),
  ).toBe(0);
  const live = await liveSet(db, "arcade");
  expect(
    live?.entries.find((entry) => entry.component === "image:arcade")
      ?.artifactId,
  ).toBe("newer-image");
});

test("a newer CI image qualified after refresh always wins", async () => {
  const { db, input } = await setup();
  const refreshed = await settleImageRefresh(input);
  expect(refreshed.state).toBe("succeeded");
  const later = await createCiBuild(101, "next-image", "verified", {
    createArtifact: true,
    digest: `sha256:${"e".repeat(64)}`,
  });
  await db.$transaction((tx) => composeVerifiedBuild(tx, later));
  const live = await liveSet(db, "arcade");
  expect(
    live?.entries.find((entry) => entry.component === "image:arcade")
      ?.artifactId,
  ).toBe("next-image");
});

test("an equal observation order key cannot create an ambiguous refresh", async () => {
  const { db, baseline } = await setup();
  if (baseline.orderMinor === null)
    throw new Error("Expected ordered source baseline");
  const build = await db.build.create({
    data: {
      id: "same-order-refresh",
      requestId: "same-order-refresh",
      serviceId: "arcade",
      sourceRevision: source,
      sourceKind: "image-refresh",
      ciUrl: null,
      repositoryId: 1,
      pipelineNumber: 100,
      registrationSequence: baseline.orderMinor,
      status: "verified",
      verifiedAt: new Date(),
      imageRefreshIntentId: requestId,
    },
  });
  await expect(
    db.$transaction((tx) => composeGuardedImageRefresh(tx, build)),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  const live = await liveSet(db, "arcade");
  expect(live?.id).toBe(baseline.id);
});

test("late CI registration cannot lose a newer image to a refresh race", async () => {
  const { db, input } = await setup();
  const acquired = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  const observed = Promise.withResolvers<undefined>();
  const held = db.$transaction(async (tx) => {
    await lock(tx, "qualification:arcade");
    acquired.resolve(undefined);
    await release.promise;
  });
  await acquired.promise;
  const settlement = settleImageRefresh({
    ...input,
    observe: () => {
      observed.resolve(undefined);
      return input.observe();
    },
  });
  await observed.promise;
  const publication = context.delivery.publish(
    {
      requestId: "late-ci",
      serviceId: "arcade",
      sourceRevision: "b".repeat(40),
      ciUrl: "https://ci.example/repos/1/pipeline/101",
      verifiedAt: new Date().toISOString(),
      artifacts: [
        {
          id: "late-ci-image",
          component: "image:arcade",
          kind: "image",
          uri: "docker.io/shepherdjerred/arcade",
          digest: `sha256:${"e".repeat(64)}`,
          version: "next",
        },
      ],
    },
    testPublisher,
    { repositoryId: 1, pipelineNumber: 101 },
  );
  release.resolve(undefined);
  const [result, published] = await Promise.all([
    settlement,
    publication,
    held,
  ]);
  expect(["succeeded", "superseded"]).toContain(result.state);
  await expect(
    context.delivery.qualify(published.buildId, "verified", testExecutor),
  ).resolves.toMatchObject({ status: "verified" });
  const live = await liveSet(db, "arcade");
  expect(
    live?.entries.find((entry) => entry.component === "image:arcade")
      ?.artifactId,
  ).toBe("late-ci-image");
}, 10_000);

test("concurrent newer CI qualification cannot be rolled back by settlement", async () => {
  const { db, input } = await setup();
  const later = await createCiBuild(101, "racing-image", "pending", {
    createArtifact: true,
    digest: `sha256:${"e".repeat(64)}`,
  });
  const [settlement, qualification] = await Promise.all([
    settleImageRefresh(input),
    context.delivery.qualify(later.id, "verified", testExecutor),
  ]);
  expect(settlement.state).toBe("superseded");
  expect(qualification.status).toBe("verified");
  const live = await liveSet(db, "arcade");
  expect(
    live?.entries.find((entry) => entry.component === "image:arcade")
      ?.artifactId,
  ).toBe("racing-image");
});

test("settlement and manual completion acquire compatible environment and qualification locks", async () => {
  const { db, input } = await setup();
  const acquired = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  const observed = Promise.withResolvers<undefined>();
  const manual = db.$transaction(async (tx) => {
    await lock(tx, `environment:${context.fixture.environment.id}`);
    acquired.resolve(undefined);
    await release.promise;
    await lock(tx, "qualification:arcade");
    await lock(tx, "versionSet:arcade");
  });
  await acquired.promise;
  const settlement = settleImageRefresh({
    ...input,
    observe: () => {
      observed.resolve(undefined);
      return input.observe();
    },
  });
  await observed.promise;
  release.resolve(undefined);
  const [result] = await Promise.all([settlement, manual]);
  expect(result.state).toBe("succeeded");
}, 10_000);

test("a pending newer source and queued manual deployment each fence settlement", async () => {
  const { db, input } = await setup();
  await createCiBuild(101, "original-image", "pending");
  await expect(settleImageRefresh(input)).resolves.toMatchObject({
    state: "superseded",
  });
  expect(
    await db.build.count({ where: { imageRefreshIntentId: requestId } }),
  ).toBe(0);
});

test("a queued manual deployment fences settlement", async () => {
  const { db, input } = await setup();
  await context.delivery.createDeployment(
    context.input("manual-choice"),
    testOperator,
  );
  await expect(settleImageRefresh(input)).resolves.toMatchObject({
    state: "superseded",
  });
  expect(
    await db.build.count({ where: { imageRefreshIntentId: requestId } }),
  ).toBe(0);
});

async function acceptEarlierManual(
  db: Awaited<ReturnType<typeof setup>>["db"],
  baselineId: string,
  request: string,
) {
  const manual = await context.delivery.createDeployment(
    { ...context.input(request), versionSetRevisionId: baselineId },
    testOperator,
  );
  const earlier = new Date("2026-01-01T00:00:00.000Z");
  await db.deployment.update({
    where: { id: manual.id },
    data: {
      status: "succeeded",
      automatic: false,
      createdAt: earlier,
      finishedAt: earlier,
    },
  });
  await db.environment.update({
    where: { id: context.fixture.environment.id },
    data: {
      acceptedDeploymentId: manual.id,
      acceptedVersionSetRevisionId: baselineId,
      desiredVersionSetRevisionId: baselineId,
      observedVersionSetRevisionId: baselineId,
      activeDeploymentId: null,
    },
  });
  return earlier;
}

test("a pre-existing accepted manual deployment fences an identical baseline", async () => {
  const { db, baseline, input } = await setup();
  const earlier = await acceptEarlierManual(db, baseline.id, "accepted-manual");
  const intent = await db.imageRefreshIntent.findUniqueOrThrow({
    where: { id: requestId },
  });
  expect(earlier.getTime()).toBeLessThan(intent.createdAt.getTime());
  const entry = await db.versionSetEntry.findUniqueOrThrow({
    where: {
      revisionId_component: {
        revisionId: baseline.id,
        component: "image:arcade",
      },
    },
  });
  expect(entry.artifactId).toBe("original-image");
  await expect(settleImageRefresh(input)).resolves.toMatchObject({
    state: "superseded",
  });
  expect(
    await db.build.count({ where: { imageRefreshIntentId: requestId } }),
  ).toBe(0);
});

test("a pinned service releases the single active slot so another service can refresh", async () => {
  const { db, baseline, input } = await setup();
  const requestB = "00000000-0000-4000-8000-000000000002";
  const sourceB = await db.build.create({
    data: {
      id: "tracker-source",
      requestId: "tracker-source",
      serviceId: "tracker",
      sourceRevision: source,
      sourceKind: "ci",
      ciUrl: "https://ci.example/repos/1/pipeline/100",
      repositoryId: 1,
      pipelineNumber: 100,
      status: "verified",
      verifiedAt: new Date(),
      artifacts: {
        create: [
          {
            id: "tracker-original",
            component: "image:tracker",
            kind: "image",
            uri: "docker.io/shepherdjerred/tracker",
            store: "docker-hub",
            digest: originalDigest,
            version: "1",
          },
        ],
      },
    },
  });
  await db.buildArtifactSelection.create({
    data: {
      buildId: sourceB.id,
      component: "image:tracker",
      artifactId: "tracker-original",
    },
  });
  const baselineB = await db.$transaction((tx) =>
    composeVerifiedBuild(tx, sourceB),
  );
  expect(baselineB).not.toBeNull();
  const originalB = await imageRefreshSourceArtifact(db, 1)(
    { serviceId: "tracker", component: "image:tracker", kind: "image" },
    100,
    source,
  );
  const requestInput = {
    requestId: requestB,
    serviceId: "tracker",
    sourceRevision: source,
    sourceCiUrl: "https://ci.example/repos/1/pipeline/100",
  };
  const frozen = () =>
    Promise.resolve({
      sourcePipelineNumber: 100,
      runnerImage: `docker.io/shepherdjerred/ci-base@sha256:${"c".repeat(64)}`,
      originalArtifacts: [originalB],
      targets: ["tracker"],
    });
  await expect(
    createImageRefreshIntent(
      db,
      requestInput,
      testExecutor.id,
      () => Promise.resolve(),
      frozen,
    ),
  ).rejects.toMatchObject({ code: "CONFLICT" });

  await acceptEarlierManual(db, baseline.id, "pinned-service-a");
  await expect(settleImageRefresh(input)).resolves.toMatchObject({
    state: "superseded",
  });
  expect(
    await db.build.count({ where: { imageRefreshIntentId: requestId } }),
  ).toBe(0);

  const admitted = await createImageRefreshIntent(
    db,
    requestInput,
    testExecutor.id,
    () => Promise.resolve(),
    frozen,
  );
  expect(admitted).toMatchObject({
    id: requestB,
    serviceId: "tracker",
    state: "requested",
  });
  await expect(
    createImageRefreshIntent(
      db,
      { ...requestInput, serviceId: "arcade" },
      testExecutor.id,
      () => Promise.resolve(),
      frozen,
    ),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await bindImageRefreshJob(
    db,
    requestB,
    {
      namespace: "delivery-image-refresh-jobs",
      name: "job-b",
      uid: "job-b",
      specFingerprint: "fingerprint",
      requestId: requestB,
    },
    testExecutor.id,
    () => Promise.resolve(),
  );
  await db.imageRefreshIntent.update({
    where: { id: requestB },
    data: { attestedPodUid: "pod-b" },
  });
  const scanB = {
    image: "shepherdjerred/tracker",
    digest: refreshedDigest,
    platform: "linux/amd64" as const,
    osDetected: true,
    high: 0,
    critical: 0,
  };
  const result = await settleImageRefresh({
    database: db,
    requestId: requestB,
    actor: testExecutor,
    repositoryId: 1,
    observe: () =>
      Promise.resolve({
        receipt: {
          requestId: requestB,
          sourceRevision: source,
          targets: ["tracker"],
          digests: { "shepherdjerred/tracker": refreshedDigest },
          retained: [],
          osScans: [scanB],
        },
        runtimeDigests: { "shepherdjerred/tracker": [originalDigest] },
      }),
  });
  expect(result.state).toBe("succeeded");
  const published = await db.artifact.findFirstOrThrow({
    where: { build: { imageRefreshIntentId: requestB } },
    include: { build: true },
  });
  expect(published).toMatchObject({
    component: "image:tracker",
    digest: refreshedDigest,
    build: {
      serviceId: "tracker",
      sourceRevision: source,
      pipelineNumber: 100,
    },
  });
  const arcade = await liveSet(db, "arcade");
  expect(
    arcade?.entries.find((entry) => entry.component === "image:arcade")
      ?.artifactId,
  ).toBe("original-image");
});

test("a manual set created after the intent fences settlement", async () => {
  const { db, input } = await setup();
  await context.delivery.compose(
    {
      requestId: "manual-set",
      serviceId: "arcade",
      components: { "image:arcade": "original-image" },
    },
    testOperator,
  );
  await expect(settleImageRefresh(input)).resolves.toMatchObject({
    state: "superseded",
  });
  expect(
    await db.build.count({ where: { imageRefreshIntentId: requestId } }),
  ).toBe(0);
});

test("an accepted environment pointing at a different selection fences settlement", async () => {
  const { db, input } = await setup();
  await db.environment.update({
    where: { id: context.fixture.environment.id },
    data: { acceptedVersionSetRevisionId: context.fixture.versionSet.id },
  });
  await expect(settleImageRefresh(input)).resolves.toMatchObject({
    state: "superseded",
  });
  expect(
    await db.build.count({ where: { imageRefreshIntentId: requestId } }),
  ).toBe(0);
});

test("a stale source is fenced without creating a build", async () => {
  const { db, input } = await setup();
  const result = await settleImageRefresh({
    ...input,
    observe: () => Promise.reject(new StaleImageRefreshSource()),
  });
  expect(result.state).toBe("superseded");
  expect(
    await db.build.count({ where: { imageRefreshIntentId: requestId } }),
  ).toBe(0);
});

test("terminal recovery is owner-only, fenced against races, and creates no build", async () => {
  const { db } = await setup();
  let called = false;
  const verify = async () => {
    called = true;
  };
  await expect(
    recoverTerminalImageRefresh(db, requestId, "other", verify),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(called).toBe(false);
  await expect(
    recoverTerminalImageRefresh(db, requestId, testExecutor.id, async () => {
      throw new Error("Kubernetes unavailable");
    }),
  ).rejects.toThrow("Kubernetes unavailable");
  const afterUnavailable = await db.imageRefreshIntent.findUniqueOrThrow({
    where: { id: requestId },
  });
  expect(afterUnavailable.state).toBe("bound");
  await expect(
    recoverTerminalImageRefresh(db, requestId, testExecutor.id, async () => {
      await db.imageRefreshIntent.update({
        where: { id: requestId },
        data: { attestedPodUid: "different-pod" },
      });
    }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  const bound = await db.imageRefreshIntent.findUniqueOrThrow({
    where: { id: requestId },
  });
  expect(bound.state).toBe("bound");
  await expect(
    recoverTerminalImageRefresh(db, requestId, testExecutor.id, verify),
  ).resolves.toMatchObject({ state: "canceled" });
  called = false;
  await expect(
    recoverTerminalImageRefresh(db, requestId, testExecutor.id, verify),
  ).resolves.toMatchObject({ state: "canceled" });
  await expect(
    recoverTerminalImageRefresh(db, requestId, "other", verify),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(called).toBe(false);
  expect(
    await db.build.count({ where: { imageRefreshIntentId: requestId } }),
  ).toBe(0);
});

test("policy redeployment supersedes a bound intent, but unavailable evidence keeps it retryable", async () => {
  const { db, input } = await setup();
  const unavailable = new Error("source unavailable");
  await expect(
    settleImageRefresh({
      ...input,
      observe: async () => {
        await verifyFrozenImageRefreshPolicy(async () => {
          throw unavailable;
        }, source);
        return input.observe();
      },
    }),
  ).rejects.toBe(unavailable);
  const bound = await db.imageRefreshIntent.findUniqueOrThrow({
    where: { id: requestId },
  });
  expect(bound.state).toBe("bound");
  const result = await settleImageRefresh({
    ...input,
    observe: async () => {
      await verifyFrozenImageRefreshPolicy(async () => {
        throw new ImageRefreshPolicyMismatch("bun.lock");
      }, source);
      return input.observe();
    },
  });
  expect(result.state).toBe("superseded");
  expect(
    await db.build.count({ where: { imageRefreshIntentId: requestId } }),
  ).toBe(0);
});

test("a confirmed terminal Job failure releases an un-attested intent", async () => {
  const { db, input } = await setup();
  await db.imageRefreshIntent.update({
    where: { id: requestId },
    data: { attestedPodUid: null },
  });
  const result = await settleImageRefresh({
    ...input,
    observeTerminalFailure: () => Promise.resolve("failed" as const),
  });
  expect(result.state).toBe("failed");
  expect(
    await db.build.count({ where: { imageRefreshIntentId: requestId } }),
  ).toBe(0);
});
