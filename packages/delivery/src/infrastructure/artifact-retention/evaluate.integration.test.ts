import { beforeEach, expect, test } from "vitest";
import type { Prisma } from "#generated/prisma/client.ts";
import type {
  RetentionObject,
  RetentionVerdict,
} from "#shared/artifact-retention-contract.ts";
import { useDeliveryHttp } from "#testing/delivery-http-fixture.ts";
import {
  fixturePrincipals,
  seedDelivery,
  testOperator,
} from "#testing/seed.ts";

/**
 * Each case inserts one old archive and only the row under test, so a rule
 * that stopped reading that row would report the archive as a candidate.
 */
const context = useDeliveryHttp({
  machineCredentials: [
    ...Object.entries(fixturePrincipals).map(([name, principal]) => ({
      token: `fixture-${name}`,
      principal,
    })),
    {
      token: "no-read",
      principal: { id: "no-read", kind: "machine", scopes: ["publish"] },
    },
  ],
  writesEnabled: true,
  defaultToken: "fixture-deployer",
});
const OLD = new Date(Date.now() - 60 * 86_400_000);
const database = () => context.cluster.database;
let environment: Prisma.EnvironmentGetPayload<object>;
let live: string;
let next = 0;

beforeEach(async () => {
  const seeded = await seedDelivery(context.delivery);
  live = seeded.versionSet.id;
  environment = await database().environment.findUniqueOrThrow({
    where: { id: seeded.environment.id },
  });
});

const digestOf = (n: number) => n.toString(16).padStart(64, "0");
const keyOf = (n: number) => `sites/arcade/${digestOf(n)}.tar`;

async function archive(
  options: {
    key?: number;
    createdAt?: Date;
    build?: Partial<Prisma.BuildUncheckedCreateInput>;
  } = {},
) {
  next += 1;
  const n = options.key ?? next;
  const id = `archive/${String(next)}`;
  const createdAt = options.createdAt ?? OLD;
  await database().build.create({
    data: {
      id: `build/${String(next)}`,
      requestId: `request/${String(next)}`,
      serviceId: "arcade",
      sourceRevision: "a".repeat(40),
      verifiedAt: createdAt,
      status: "verified",
      ciUrl: "https://woodpecker.sjer.red/repos/1/pipeline/0",
      repositoryId: 1,
      // Below the seed's live set, so the build itself is settled history.
      pipelineNumber: 0,
      createdAt,
      ...options.build,
      artifacts: {
        create: {
          id,
          component: "archive:site",
          kind: "archive",
          uri: `s3://delivery-artifacts/${keyOf(n)}`,
          store: "delivery-artifacts",
          digest: `sha256:${digestOf(n)}`,
          version: "1.0.0",
          createdAt,
        },
      },
    },
  });
  return { id, key: keyOf(n), buildId: `build/${String(next)}`, n };
}

async function set(artifactId: string, createdAt = OLD) {
  next += 1;
  const id = `set/${String(next)}`;
  await database().versionSet.create({
    data: {
      id,
      serviceId: "arcade",
      revision: 1000 + next,
      lineage: "0".repeat(64),
      createdAt,
      entries: { create: { component: "archive:site", artifactId } },
    },
  });
  return id;
}

async function deploymentOf(
  setId: string,
  overrides: Partial<Prisma.DeploymentUncheckedCreateInput> = {},
) {
  next += 1;
  const id = `deployment/${String(next)}`;
  await database().deployment.create({
    data: {
      id,
      requestId: id,
      environmentId: environment.id,
      serviceId: "arcade",
      versionSetRevisionId: setId,
      pipelineRevisionId: environment.pipelineRevisionId,
      configurationId: environment.declaredConfigurationId,
      catalogRevision: "test",
      expectedGeneration: 0,
      kind: "deploy",
      status: "failed",
      requestedBy: "test",
      createdAt: OLD,
      finishedAt: OLD,
      ...overrides,
    },
  });
  return id;
}

const listed = (key: string, lastModified = OLD): RetentionObject => ({
  key,
  size: 10,
  lastModified: lastModified.toISOString(),
});

async function verdict(key: string): Promise<RetentionVerdict | undefined> {
  const decision = await context
    .client()
    .evaluateArtifactRetention({ scope: "recheck", objects: [listed(key)] });
  expect(decision.blocked).toEqual([]);
  expect(decision.candidates).toHaveLength(
    decision.totals[0]?.verdict.startsWith("candidate") === true ? 1 : 0,
  );
  return decision.totals[0]?.verdict;
}

test("an old archive nothing references is a candidate, registered or not", async () => {
  const unused = await archive();
  expect(await verdict(unused.key)).toBe("candidate-unreferenced");
  expect(await verdict(keyOf(999_999))).toBe("candidate-unregistered");
  await set(unused.id);
  // A composed set no deployment ever accepted is not a rollback candidate.
  expect(await verdict(unused.key)).toBe("candidate-unreferenced");
});

test.each([
  "desiredVersionSetRevisionId",
  "observedVersionSetRevisionId",
  "acceptedVersionSetRevisionId",
])("an environment's %s is retained", async (field) => {
  const pinned = await archive();
  await database().environment.update({
    where: { id: environment.id },
    data: { [field]: await set(pinned.id) },
  });
  expect(await verdict(pinned.key)).toBe("environment");
});

test.each(["queued", "awaiting_approval", "running", "a-future-status"])(
  "a %s deployment holds its set and the set it would restore",
  async (status) => {
    const target = await archive();
    const previous = await archive();
    await deploymentOf(await set(target.id), {
      status,
      finishedAt: null,
      previousAcceptedVersionSetRevisionId: await set(previous.id),
    });
    expect(await verdict(target.key)).toBe("held-deployment");
    expect(await verdict(previous.key)).toBe("held-deployment");
  },
);

test("a failed deployment is released, until something still holds it", async () => {
  const target = await archive();
  const id = await deploymentOf(await set(target.id));
  expect(await verdict(target.key)).toBe("candidate-unreferenced");
  const holds: [() => Promise<unknown>, () => Promise<unknown>][] = [
    [
      () =>
        database().deployment.update({
          where: { id },
          data: { recoveryRequired: true },
        }),
      () =>
        database().deployment.update({
          where: { id },
          data: { recoveryRequired: false },
        }),
    ],
    [
      () =>
        database().environment.update({
          where: { id: environment.id },
          data: { activeDeploymentId: id },
        }),
      () =>
        database().environment.update({
          where: { id: environment.id },
          data: { activeDeploymentId: null },
        }),
    ],
    [
      () =>
        database().targetLock.create({
          data: { instance: "lock/1", deploymentId: id },
        }),
      () => database().targetLock.deleteMany(),
    ],
    [
      () =>
        database().platformLock.create({
          data: { id: "platform", deploymentId: id },
        }),
      () => database().platformLock.deleteMany(),
    ],
    [
      () =>
        database().outbox.create({
          data: { deploymentId: id, workflowId: "workflow/1" },
        }),
      () => database().outbox.deleteMany(),
    ],
  ];
  for (const [hold, release] of holds) {
    await hold();
    expect(await verdict(target.key)).toBe("held-deployment");
    await release();
    expect(await verdict(target.key)).toBe("candidate-unreferenced");
  }
});

test("a recovery intent holds its deployment until it settles and restores", async () => {
  const target = await archive();
  const deploymentId = await deploymentOf(await set(target.id));
  const intent = await database().recoveryIntent.create({
    data: {
      id: "intent/1",
      kind: "content",
      deploymentId,
      sequence: 1,
      requestedBy: "test",
      reason: "test",
      expectedGeneration: 0,
      fingerprint: `sha256:${"f".repeat(64)}`,
      createdAt: OLD,
    },
  });
  const update = (data: Prisma.RecoveryIntentUncheckedUpdateInput) =>
    database().recoveryIntent.update({ where: { id: intent.id }, data });
  expect(await verdict(target.key)).toBe("held-deployment");
  await update({ status: "succeeded", barrier: { held: true } });
  expect(await verdict(target.key)).toBe("held-deployment");
  await update({ barrierRestoredAt: OLD });
  expect(await verdict(target.key)).toBe("candidate-unreferenced");
});

const DAY_MS = 86_400_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS);

/** Accepts each set in turn, `days` ago; the last one is current. */
async function acceptances(...days: number[]) {
  const accepted = [];
  for (const age of days) {
    const entry = await archive();
    const setId = await set(entry.id);
    const deploymentId = await deploymentOf(setId, {
      status: "succeeded",
      finishedAt: daysAgo(age),
    });
    accepted.push({ ...entry, setId, deploymentId });
  }
  return accepted;
}

async function acceptedVerdicts(entries: { key: string }[]) {
  const verdicts = [];
  for (const { key } of entries) verdicts.push(await verdict(key));
  return verdicts;
}

test("the rollback window runs from a set's replacement, not its acceptance", async () => {
  // Live 90 to 50 days ago, 50 to 13, 13 to 2, and since.
  const entries = await acceptances(90, 50, 13, 2);
  expect(await acceptedVerdicts(entries)).toEqual([
    "candidate-unreferenced",
    "accepted",
    "accepted",
    "accepted",
  ]);
});

test("the current accepted set and the one before it stay at any age", async () => {
  const entries = await acceptances(90, 80, 70, 60);
  // The accepted set again, as a rebind does: its predecessor stays the same.
  await deploymentOf(entries[3]?.setId ?? "", {
    kind: "rebind",
    status: "succeeded",
    finishedAt: daysAgo(55),
  });
  // Worker adoption accepts nothing, so it neither replaces nor keeps a set.
  const adopted = await archive();
  await deploymentOf(await set(adopted.id), {
    kind: "adopt-worker",
    status: "succeeded",
    finishedAt: daysAgo(50),
  });
  expect(await acceptedVerdicts([...entries, adopted])).toEqual([
    "candidate-unreferenced",
    "candidate-unreferenced",
    "accepted",
    "accepted",
    "candidate-unreferenced",
  ]);
});

test("a set without a finish time counts as never replaced", async () => {
  const [first, second] = await acceptances(90, 80);
  await acceptances(70, 60);
  await database().deployment.updateMany({
    where: { id: { in: [second?.deploymentId ?? ""] } },
    data: { finishedAt: null },
  });
  expect(await verdict(first?.key ?? "")).toBe("candidate-unreferenced");
  expect(await verdict(second?.key ?? "")).toBe("accepted");
});

test("a longer configured window keeps more, and an unread one deletes nothing", async () => {
  const [replaced] = await acceptances(90, 50, 40, 30);
  const key = replaced?.key ?? "";
  const { policy } = context.delivery;
  try {
    expect(await verdict(key)).toBe("candidate-unreferenced");
    context.delivery.policy = {
      ...policy,
      reclaimWindowDays: () => Promise.resolve(60),
    };
    expect(await verdict(key)).toBe("accepted");
    context.delivery.policy = {
      ...policy,
      reclaimWindowDays: () => Promise.resolve(undefined),
    };
    const decision = await context.client().evaluateArtifactRetention({
      scope: "recheck",
      objects: [listed(key)],
    });
    expect(decision.candidates).toEqual([]);
    expect(decision.blocked).toHaveLength(1);
  } finally {
    context.delivery.policy = policy;
  }
});

test("a set whose archive may be gone is refused before anything is recorded", async () => {
  const [expired, previous] = await acceptances(90, 80, 70);
  const neverAccepted = await archive();
  const unusedSet = await set(neverAccepted.id);
  const before = await database().deployment.count();
  const { candidates } = await context
    .client()
    .rollbackCandidates(environment.id);
  const reasons = new Map(
    candidates.map((entry) => [entry.deploymentId, entry.reason]),
  );
  const refusal =
    /archive:site is past the 14-day rollback window, so its archive may be deleted \(A6\)/u;
  expect(reasons.get(expired?.deploymentId ?? "")).toMatch(refusal);
  expect(reasons.get(previous?.deploymentId ?? "")).toBeNull();
  const request = {
    environmentId: environment.id,
    expectedGeneration: environment.generation,
  };
  await expect(
    context.delivery.createDeployment(
      {
        ...request,
        requestId: "expired-rollback",
        kind: "rollback",
        selectionDeploymentId: expired?.deploymentId ?? "",
      },
      testOperator,
    ),
  ).rejects.toThrow(refusal);
  // An override approval decides eligibility, not whether the bytes exist.
  await expect(
    context.delivery.createDeployment(
      {
        ...request,
        requestId: "expired-deploy",
        kind: "deploy",
        versionSetRevisionId: unusedSet,
        override: true,
      },
      testOperator,
    ),
  ).rejects.toThrow(refusal);
  await expect(
    context.delivery.compose(
      {
        requestId: "expired-compose",
        serviceId: "arcade",
        components: { "archive:site": neverAccepted.id },
      },
      testOperator,
    ),
  ).rejects.toThrow(refusal);
  expect(await database().deployment.count()).toBe(before);
});

test("one object shared by several artifact rows stays while any is referenced", async () => {
  const first = await archive();
  const second = await archive({ key: first.n });
  expect(await verdict(first.key)).toBe("candidate-unreferenced");
  await deploymentOf(await set(second.id), { status: "succeeded" });
  expect(await verdict(first.key)).toBe("accepted");
});

test("the live set and the newest automatic set are retained", async () => {
  const inLive = await archive();
  await database().versionSetEntry.create({
    data: {
      revisionId: live,
      component: "archive:site",
      artifactId: inLive.id,
    },
  });
  // The seed's set is recent; age it so only its liveness retains it.
  await database().versionSet.update({
    where: { id: live },
    data: { createdAt: OLD },
  });
  expect(await verdict(inLive.key)).toBe("live-set");
  const other = await archive();
  await database().versionSet.update({
    where: { id: await set(other.id) },
    data: {
      automatic: true,
      orderMajor: 9,
      orderMinor: 0,
      qualifiedBuildId: other.buildId,
    },
  });
  expect(await verdict(other.key)).toBe("live-set");
});

test("builds that can still compose a set keep their own and retained archives", async () => {
  for (const build of [
    { status: "pending" },
    { status: "a-future-status" },
    { pipelineNumber: 50 },
    // A migrated build carries no order key to compare with the live set.
    {
      sourceKind: "migrated",
      ciUrl: null,
      repositoryId: null,
      pipelineNumber: null,
    },
  ]) {
    const own = await archive({ build });
    const retained = await archive();
    expect(await verdict(own.key)).toBe("open-build");
    await database().buildArtifactSelection.create({
      data: {
        buildId: own.buildId,
        component: "archive:other",
        artifactId: retained.id,
      },
    });
    expect(await verdict(retained.key)).toBe("open-build");
  }
  const failed = await archive({
    build: { status: "failed", pipelineNumber: 50 },
  });
  expect(await verdict(failed.key)).toBe("candidate-unreferenced");
});

test("platform, worker and forum baseline references are retained", async () => {
  const [platform, worker, image, bundle] = [
    await archive(),
    await archive(),
    await archive(),
    await archive(),
  ];
  const deploymentId = await deploymentOf(live, { status: "succeeded" });
  await database().platformArtifactReference.create({
    data: {
      deploymentId,
      kind: "root-chart",
      selector: "s",
      artifactId: platform.id,
    },
  });
  await database().workerVersion.create({
    data: {
      id: "worker/1",
      environmentId: environment.id,
      buildId: worker.buildId,
      artifactId: worker.id,
      introducedByDeploymentId: deploymentId,
      host: {},
      retiredAt: OLD,
    },
  });
  await database().forumBaselineIntent.create({
    data: {
      id: "baseline/1",
      environmentId: environment.id,
      imageArtifactId: image.id,
      bundleArtifactId: bundle.id,
      requestedBy: "test",
      reason: "test",
      expectedEnvironmentGeneration: 0,
      pipelineRevisionId: environment.pipelineRevisionId,
      configurationRevision: "config/1",
      snapshotFingerprint: "f",
      workflowId: "baseline/1",
      createdAt: OLD,
    },
  });
  expect(await verdict(platform.key)).toBe("platform");
  expect(await verdict(worker.key)).toBe("worker");
  expect(await verdict(image.key)).toBe("forum-baseline");
  expect(await verdict(bundle.key)).toBe("forum-baseline");
});

test("anything registered, composed, deployed or selected recently is retained", async () => {
  const now = new Date();
  const registered = await archive({ createdAt: now });
  const composed = await archive();
  await set(composed.id, now);
  const deployed = await archive();
  await deploymentOf(await set(deployed.id), { finishedAt: now });
  const selected = await archive();
  const selecting = await archive({ createdAt: now });
  await database().buildArtifactSelection.create({
    data: {
      buildId: selecting.buildId,
      component: "archive:other",
      artifactId: selected.id,
    },
  });
  for (const { key } of [registered, composed, deployed, selected])
    expect(await verdict(key)).toBe("recent");
});

test("a registered digest that contradicts its key blocks every deletion", async () => {
  const bad = await archive();
  await database().artifact.update({
    where: { id: bad.id },
    data: { digest: `sha256:${"f".repeat(64)}` },
  });
  const other = await archive();
  const decision = await context.client().evaluateArtifactRetention({
    scope: "inventory",
    listingStartedAt: new Date().toISOString(),
    objects: [listed(bad.key), listed(other.key)],
  });
  expect(decision.blocked).toHaveLength(1);
  expect(decision.candidates).toEqual([]);
});

test("the route needs read scope, and accepts a listing over the default body limit", async () => {
  const objects = Array.from({ length: 12_000 }, (_, n) =>
    listed(keyOf(5_000_000 + n)),
  );
  const decision = await context.client().evaluateArtifactRetention({
    scope: "inventory",
    listingStartedAt: new Date().toISOString(),
    objects,
  });
  expect(decision.candidates).toHaveLength(12_000);
  await expect(
    context
      .client("no-read")
      .evaluateArtifactRetention({ scope: "recheck", objects: [listed("x")] }),
  ).rejects.toMatchObject({ status: 403 });
});
