import { expect, test } from "vitest";
import { Prisma } from "#generated/prisma/client.ts";
import { retryRequest } from "#infrastructure/selection/request.ts";
import type { WorkerVersion } from "#shared/contract.ts";
import { recipeFromPipeline } from "#shared/model/recipe-adapter.ts";
import { freshWorkerProof } from "#testing/worker-fixture.ts";
import { workerPoolSuite } from "#testing/worker-pool-suite.ts";
import { publishCiRunner } from "#testing/model-fixture.ts";
import { testExecutor, testOperator } from "#testing/seed.ts";
import { AUTO_RETIRE_ACTOR } from "./auto-retirement.ts";

const suite = workerPoolSuite();

test("an idle environment offers its retained, unreferenced hosts but never the accepted candidate", async () => {
  const { workerA, workerB, env } = await suite.fixture.acceptedPool();
  const { environments } =
    await suite.delivery.retirementCandidates(testExecutor);
  expect(environments).toHaveLength(1);
  const [candidates] = environments;
  expect(candidates).toMatchObject({
    environmentId: env.id,
    generation: env.generation,
    workers: [
      {
        id: workerA.id,
        generation: workerA.generation,
        buildId: workerA.buildId,
      },
    ],
  });
  expect(candidates?.pool.candidateBuildId).toBe(workerB.buildId);
  expect(candidates?.pool.versions.map((row) => row.id).toSorted()).toEqual(
    [workerA.id, workerB.id].toSorted(),
  );
});

test("the executor requests a guarded retirement as delivery/auto-retire, once per host generation", async () => {
  const { workerA, env } = await suite.fixture.acceptedPool();
  const input = {
    expectedEnvironmentGeneration: env.generation,
    expectedWorkerGeneration: workerA.generation,
  };
  const requested = await suite.delivery.autoRetireWorker(
    workerA.id,
    input,
    testExecutor,
  );
  expect(requested).toMatchObject({
    kind: "retire-host",
    requestedBy: AUTO_RETIRE_ACTOR.id,
  });
  expect(
    await suite.delivery.autoRetireWorker(workerA.id, input, testExecutor),
  ).toEqual(requested);
  // A pending retirement leaves the environment busy: nothing more is offered.
  const { environments } =
    await suite.delivery.retirementCandidates(testExecutor);
  expect(environments).toEqual([]);
});

test("the executor retires a batch of drained hosts in one guarded deployment", async () => {
  const pool = await suite.fixture.acceptedPool();
  const { workerA, workerB, env } = pool;
  // A newer accepted release makes workerB a retained host beside workerA.
  const c = await suite.fixture.acceptedRelease(3);
  const workerC = await suite.fixture.adopt(c);
  await suite.fixture.freeze(c);
  const current = await suite.cluster.database.environment.findUniqueOrThrow({
    where: { id: env.id },
  });
  const input = {
    expectedEnvironmentGeneration: current.generation,
    workers: [
      { id: workerA.id, generation: workerA.generation },
      { id: workerB.id, generation: workerB.generation },
    ],
  };
  const requested = await suite.delivery.autoRetireWorkers(input, testExecutor);
  expect(requested).toMatchObject({
    kind: "retire-host",
    requestedBy: AUTO_RETIRE_ACTOR.id,
  });
  expect(requested.workerSnapshot).toMatchObject({
    candidateBuildId: workerC.buildId,
    retiringWorkerId: workerA.id,
    retiringWorkerIds: [workerA.id, workerB.id],
  });
  const byId = new Map(
    (requested.workerSnapshot?.versions ?? []).map((row) => [row.id, row]),
  );
  expect(byId.get(workerA.id)).toMatchObject({ replicas: 0 });
  expect(byId.get(workerB.id)).toMatchObject({ replicas: 0 });
  expect(byId.get(workerC.id)).toMatchObject({ replicas: 1 });
  // Replaying the exact batch returns the original deployment.
  expect(await suite.delivery.autoRetireWorkers(input, testExecutor)).toEqual(
    requested,
  );
  // A claim that proves only one host of the batch is refused.
  await expect(
    suite.delivery.claim(requested.id, testExecutor, {
      workers: [
        {
          workerId: workerA.id,
          proofs: freshWorkerProof(workerA, workerC.buildId).proofs,
        },
      ],
    }),
  ).rejects.toMatchObject({ code: "INVALID" });
  const claimed = await suite.delivery.claim(requested.id, testExecutor, {
    workers: [
      {
        workerId: workerA.id,
        proofs: freshWorkerProof(workerA, workerC.buildId).proofs,
      },
      {
        workerId: workerB.id,
        proofs: freshWorkerProof(workerB, workerC.buildId).proofs,
      },
    ],
  });
  expect(claimed.deployment.status).toBe("running");
  await suite.delivery.finish(
    requested.id,
    {
      status: "succeeded",
      message: "Retired batch",
      recoveryRequired: false,
      observedRevisionId: requested.versionSetRevisionId,
      evidence: [
        { kind: "reconciliation", summary: "Exact frozen pool applied" },
        { kind: "acceptance", summary: "Retired hosts absent" },
      ],
    },
    testExecutor,
  );
  const rows = await suite.cluster.database.workerVersion.findMany({
    where: { id: { in: [workerA.id, workerB.id] } },
  });
  expect(rows).toHaveLength(2);
  for (const row of rows) {
    expect(row.replicas).toBe(0);
    expect(row.retiredAt).not.toBeNull();
  }
  expect(
    await suite.cluster.database.workerVersion.findUniqueOrThrow({
      where: { id: workerC.id },
    }),
  ).toMatchObject({ replicas: 1 });
});

test("a one-host retirement after a batch does not inherit the batch retiring set", async () => {
  const pool = await suite.fixture.acceptedPool();
  const { workerA, workerB, env } = pool;
  const c = await suite.fixture.acceptedRelease(3);
  const workerC = await suite.fixture.adopt(c);
  await suite.fixture.freeze(c);
  const d = await suite.fixture.acceptedRelease(4);
  const workerD = await suite.fixture.adopt(d);
  await suite.fixture.freeze(d);
  const current = await suite.cluster.database.environment.findUniqueOrThrow({
    where: { id: env.id },
  });
  const batch = await suite.delivery.autoRetireWorkers(
    {
      expectedEnvironmentGeneration: current.generation,
      workers: [
        { id: workerA.id, generation: workerA.generation },
        { id: workerB.id, generation: workerB.generation },
      ],
    },
    testExecutor,
  );
  await suite.delivery.claim(batch.id, testExecutor, {
    workers: [
      {
        workerId: workerA.id,
        proofs: freshWorkerProof(workerA, workerD.buildId).proofs,
      },
      {
        workerId: workerB.id,
        proofs: freshWorkerProof(workerB, workerD.buildId).proofs,
      },
    ],
  });
  await suite.delivery.finish(
    batch.id,
    {
      status: "succeeded",
      message: "Retired batch",
      recoveryRequired: false,
      observedRevisionId: batch.versionSetRevisionId,
      evidence: [
        { kind: "reconciliation", summary: "Exact frozen pool applied" },
        { kind: "acceptance", summary: "Retired hosts absent" },
      ],
    },
    testExecutor,
  );
  // WorkerC is still live under the same accepted revision, whose latest
  // succeeded pool is the batch's. Retiring it alone must freeze a singular
  // snapshot, not the batch's inherited plural set.
  const [freshEnv, freshC] = await Promise.all([
    suite.cluster.database.environment.findUniqueOrThrow({
      where: { id: env.id },
    }),
    suite.cluster.database.workerVersion.findUniqueOrThrow({
      where: { id: workerC.id },
    }),
  ]);
  const single = await suite.delivery.autoRetireWorker(
    workerC.id,
    {
      expectedEnvironmentGeneration: freshEnv.generation,
      expectedWorkerGeneration: freshC.generation,
    },
    testExecutor,
  );
  expect(single.workerSnapshot).toMatchObject({
    candidateBuildId: workerD.buildId,
    retiringWorkerId: workerC.id,
  });
  expect(single.workerSnapshot?.retiringWorkerIds).toBeUndefined();
  const claimed = await suite.delivery.claim(
    single.id,
    testExecutor,
    freshWorkerProof(workerC, workerD.buildId),
  );
  expect(claimed.deployment.status).toBe("running");
});

test("only the executor proposes retirements", async () => {
  const { workerA, env } = await suite.fixture.acceptedPool();
  await expect(
    suite.delivery.retirementCandidates(testOperator),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(
    suite.delivery.autoRetireWorker(
      workerA.id,
      {
        expectedEnvironmentGeneration: env.generation,
        expectedWorkerGeneration: workerA.generation,
      },
      testOperator,
    ),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});

type Refusal = "failed" | "auto-canceled" | "operator-requested-canceled";

/** Ends a retirement of `workerA` without retiring it, as `refusal` describes. */
async function refuseRetirement(
  refusal: Refusal,
  pool: Awaited<ReturnType<typeof suite.fixture.acceptedPool>>,
) {
  const { workerA, workerB, env } = pool;
  const input = {
    expectedEnvironmentGeneration: env.generation,
    expectedWorkerGeneration: workerA.generation,
  };
  if (refusal === "operator-requested-canceled") {
    const requested = await suite.delivery.retireWorker(
      workerA.id,
      { requestId: "operator-retirement", ...input },
      testOperator,
    );
    await suite.delivery.cancel(requested.id, testOperator);
    return;
  }
  const requested = await suite.delivery.autoRetireWorker(
    workerA.id,
    input,
    testExecutor,
  );
  if (refusal === "auto-canceled") {
    await suite.delivery.cancel(requested.id, testOperator);
    return;
  }
  await suite.delivery.claim(
    requested.id,
    testExecutor,
    freshWorkerProof(workerA, workerB.buildId),
  );
  await suite.delivery.finish(
    requested.id,
    {
      status: "failed",
      message: "Retirement fence refused",
      recoveryRequired: false,
      evidence: [{ kind: "preflight", summary: "Pinned execution appeared" }],
    },
    testExecutor,
  );
}

function offeredHosts(
  environments: Awaited<
    ReturnType<typeof suite.delivery.retirementCandidates>
  >["environments"],
) {
  return environments.flatMap(({ workers }) => workers.map(({ id }) => id));
}

test.each(["failed", "auto-canceled", "operator-requested-canceled"] as const)(
  "a %s retirement suppresses its host only until a different set revision is accepted",
  async (refusal) => {
    const pool = await suite.fixture.acceptedPool();
    const { workerA, env } = pool;
    await refuseRetirement(refusal, pool);
    const { environments } =
      await suite.delivery.retirementCandidates(testExecutor);
    expect(offeredHosts(environments)).not.toContain(workerA.id);
    await expect(
      suite.delivery.autoRetireWorker(
        workerA.id,
        {
          expectedEnvironmentGeneration: env.generation,
          expectedWorkerGeneration: workerA.generation,
        },
        testExecutor,
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    // A new accepted selection fixes forward (D2, D3): the host is offered
    // again, and the request still re-proves it at claim.
    const c = await suite.fixture.acceptedRelease(3);
    const workerC = await suite.fixture.adopt(c);
    await suite.fixture.freeze(c);
    const next = await suite.delivery.retirementCandidates(testExecutor);
    expect(offeredHosts(next.environments)).toContain(workerA.id);
    const offer = next.environments.find(
      ({ environmentId }) => environmentId === env.id,
    );
    if (offer === undefined) throw new Error("Environment was not offered");
    const requested = await suite.delivery.autoRetireWorker(
      workerA.id,
      {
        expectedEnvironmentGeneration: offer.generation,
        expectedWorkerGeneration: workerA.generation,
      },
      testExecutor,
    );
    expect(requested).toMatchObject({
      kind: "retire-host",
      status: "queued",
      requestedBy: AUTO_RETIRE_ACTOR.id,
      versionSetRevisionId: c.version.id,
    });
    await expect(
      suite.delivery.claim(requested.id, testExecutor),
    ).rejects.toMatchObject({ code: "INVALID" });
    const claimed = await suite.delivery.claim(
      requested.id,
      testExecutor,
      freshWorkerProof(workerA, workerC.buildId),
    );
    expect(claimed.deployment.status).toBe("running");
  },
);

test("offers follow the accepted set's frozen pool, not an accepted pointer that froze none", async () => {
  const { a, b, workerA, workerB, env } = await suite.fixture.acceptedPool();
  const database = suite.cluster.database;
  // A later host-only acceptance of the same set moves the accepted pointer
  // to a deployment that carries no routing candidate.
  const later = new Date(Date.now() + 60_000);
  await database.deployment.update({
    where: { id: a.deployment.id },
    data: {
      kind: "adopt-worker",
      versionSetRevisionId: b.version.id,
      workerSnapshot: Prisma.DbNull,
      finishedAt: later,
    },
  });
  await database.environment.update({
    where: { id: env.id },
    data: { acceptedDeploymentId: a.deployment.id },
  });
  const { environments } =
    await suite.delivery.retirementCandidates(testExecutor);
  expect(environments).toHaveLength(1);
  expect(environments[0]?.pool.candidateBuildId).toBe(workerB.buildId);
  expect(offeredHosts(environments)).toEqual([workerA.id]);
  const requested = await suite.delivery.autoRetireWorker(
    workerA.id,
    {
      expectedEnvironmentGeneration: env.generation,
      expectedWorkerGeneration: workerA.generation,
    },
    testExecutor,
  );
  expect(requested.workerSnapshot).toMatchObject({
    candidateBuildId: workerB.buildId,
    restoredFromDeploymentId: b.deployment.id,
    retiringWorkerId: workerA.id,
  });
});

test("an environment whose releases require approval is offered, and its retirement is queued without one", async () => {
  const { workerA, env } = await suite.fixture.acceptedPool();
  await suite.cluster.database.environment.update({
    where: { id: env.id },
    data: { approvalPolicy: "required" },
  });
  const { environments } =
    await suite.delivery.retirementCandidates(testExecutor);
  expect(offeredHosts(environments)).toEqual([workerA.id]);
  const requested = await suite.delivery.autoRetireWorker(
    workerA.id,
    {
      expectedEnvironmentGeneration: env.generation,
      expectedWorkerGeneration: workerA.generation,
    },
    testExecutor,
  );
  expect(requested).toMatchObject({
    kind: "retire-host",
    status: "queued",
  });
  // Skipping approval never skips the drainage proof.
  await expect(
    suite.delivery.claim(requested.id, testExecutor),
  ).rejects.toMatchObject({ code: "INVALID" });
});

test("an environment that no longer admits releases is never offered", async () => {
  const { env } = await suite.fixture.acceptedPool();
  await suite.cluster.database.environment.update({
    where: { id: env.id },
    data: { lifecycle: "retired" },
  });
  const { environments } =
    await suite.delivery.retirementCandidates(testExecutor);
  expect(environments).toEqual([]);
});

async function requestRetirement(worker: WorkerVersion) {
  const env = await suite.cluster.database.environment.findUniqueOrThrow({
    where: { id: worker.environmentId },
  });
  return suite.delivery.autoRetireWorker(
    worker.id,
    {
      expectedEnvironmentGeneration: env.generation,
      expectedWorkerGeneration: worker.generation,
    },
    testExecutor,
  );
}

/** Retires `worker` through the executor's guarded path; returns the accepted retirement. */
async function retire(worker: WorkerVersion, candidateBuildId: string) {
  const requested = await requestRetirement(worker);
  await suite.delivery.claim(
    requested.id,
    testExecutor,
    freshWorkerProof(worker, candidateBuildId),
  );
  await suite.delivery.finish(
    requested.id,
    {
      status: "succeeded",
      message: "Retired",
      recoveryRequired: false,
      observedRevisionId: requested.versionSetRevisionId,
      evidence: [
        { kind: "reconciliation", summary: "Exact frozen pool applied" },
        { kind: "acceptance", summary: "Retired host absent" },
      ],
    },
    testExecutor,
  );
  return suite.cluster.database.deployment.findUniqueOrThrow({
    where: { id: requested.id },
  });
}

async function automaticPool() {
  const pool = await suite.fixture.acceptedPool();
  await suite.cluster.database.environment.update({
    where: { id: pool.env.id },
    data: { automatic: true },
  });
  return {
    ...pool,
    reconcile: async () => {
      const { deployments } = await suite.delivery.reconcile(
        [pool.env.id],
        testExecutor,
      );
      return deployments;
    },
  };
}

test("a settled host retirement preserves failed release suppression (D2)", async () => {
  const { b, workerA, workerB, reconcile } = await automaticPool();
  const database = suite.cluster.database;
  const failed = await suite.fixture.publishRelease(3);
  const deployments = await reconcile();
  expect(deployments).toHaveLength(1);
  const [failedId] = deployments;
  if (failedId === undefined) throw new Error("Automatic release missing");
  expect(
    await database.deployment.findUniqueOrThrow({ where: { id: failedId } }),
  ).toMatchObject({
    kind: "deploy",
    automatic: true,
    versionSetRevisionId: failed.version.id,
  });
  await suite.delivery.claim(failedId, testExecutor);
  await suite.delivery.finish(
    failedId,
    {
      status: "failed",
      message: "Candidate preflight refused",
      recoveryRequired: false,
      evidence: [],
    },
    testExecutor,
  );
  const retired = await retire(workerA, workerB.buildId);
  expect(retired).toMatchObject({
    kind: "retire-host",
    status: "succeeded",
    versionSetRevisionId: b.version.id,
  });
  expect(await reconcile()).toEqual([]);

  const detail = await suite.delivery.detail(failedId);
  const retry = await suite.delivery.createDeployment(
    {
      ...retryRequest(detail),
      requestId: "operator-retry",
      expectedGeneration: detail.environment.generation,
    },
    testOperator,
  );
  expect(retry).toMatchObject({
    kind: "deploy",
    status: "queued",
    automatic: false,
    versionSetRevisionId: failed.version.id,
  });
  await suite.delivery.cancel(retry.id, testOperator);

  const newer = await suite.fixture.publishRelease(4);
  const next = await reconcile();
  expect(next).toHaveLength(1);
  const [nextId] = next;
  if (nextId === undefined) throw new Error("New automatic release missing");
  expect(
    await database.deployment.findUniqueOrThrow({ where: { id: nextId } }),
  ).toMatchObject({ automatic: true, versionSetRevisionId: newer.version.id });
});

test("an unsettled host retirement still holds automatic selection (D2, D5)", async () => {
  const { workerA, workerB, env, reconcile } = await automaticPool();
  const requested = await requestRetirement(workerA);
  await suite.fixture.publishRelease(3);
  expect(await reconcile()).toEqual([]);
  await suite.delivery.claim(
    requested.id,
    testExecutor,
    freshWorkerProof(workerA, workerB.buildId),
  );
  expect(await reconcile()).toEqual([]);
  await suite.delivery.finish(
    requested.id,
    {
      status: "failed",
      message: "Retirement effect requires independent observation",
      recoveryRequired: true,
      evidence: [],
    },
    testExecutor,
  );
  expect(await reconcile()).toEqual([]);
  expect(
    await suite.cluster.database.environment.findUniqueOrThrow({
      where: { id: env.id },
    }),
  ).toMatchObject({ activeDeploymentId: requested.id });
});

test("a host retirement keeps the watch of the deployment it follows (W1)", async () => {
  const { workerA, workerB, env } = await suite.fixture.acceptedPool();
  const accepted = await suite.cluster.database.environment.findUniqueOrThrow({
    where: { id: env.id },
  });
  if (accepted.acceptedDeploymentId === null)
    throw new Error("Fixture pool has no accepted deployment");
  const settledAt = new Date("2026-11-10T00:00:00.000Z");
  await suite.cluster.database.deployment.update({
    where: { id: accepted.acceptedDeploymentId },
    data: { monitorState: "settled", monitorSettledAt: settledAt },
  });
  const retired = await retire(workerA, workerB.buildId);
  expect(retired).toMatchObject({
    monitorState: "settled",
    monitorSettledAt: settledAt,
  });
});

const claimedAt = new Date(Date.now() - 60 * 60_000);
const acceptedAt = new Date(claimedAt.getTime() + 5 * 60_000);
/** Active after the original claim, before any retirement's own claim. */
const sinceClaim = new Date(claimedAt.getTime() + 10 * 60_000).toISOString();
const beforeClaim = new Date(claimedAt.getTime() - 60_000).toISOString();

/**
 * Three retained hosts, the newest accepted an hour ago under a recipe that
 * declares a monitor, and still watching.
 */
async function watchingPool() {
  const pool = await suite.fixture.acceptedPool();
  // An Application recipe's retirement admits under the CI runner image.
  await publishCiRunner(suite.delivery);
  const c = await suite.fixture.acceptedRelease(3);
  const workerC = await suite.fixture.adopt(c);
  await suite.fixture.freeze(c);
  const recipe = recipeFromPipeline(suite.fixture.workerPipeline.definition);
  if (recipe.kind !== "kubernetes-application")
    throw new Error("The worker fixture converts to an Application recipe");
  await suite.cluster.database.pipeline.create({
    data: {
      id: "central/monitored-worker-fixture",
      definition: {
        ...recipe,
        oracle: {
          ...recipe.oracle,
          monitor: {
            component: "image:temporal-worker",
            alarms: {
              matchers: { environment: "temporal/prod" },
              severities: ["critical"],
            },
            evidence: [
              {
                key: "workflows",
                query:
                  'sum(increase(temporal_workflow_completed{version="$version"}[$window]))',
                threshold: 100,
              },
            ],
            policy: "hold",
          },
        },
      },
    },
  });
  const accepted = await suite.cluster.database.deployment.update({
    where: { id: c.deployment.id },
    data: {
      pipelineRevisionId: "central/monitored-worker-fixture",
      monitorState: "watching",
      monitorSettledAt: null,
      startedAt: claimedAt,
      finishedAt: acceptedAt,
    },
  });
  return { ...pool, workerC, accepted };
}

function observation(activeAt: string[] = []) {
  return {
    observedAt: new Date().toISOString(),
    window: "120s",
    alarms: activeAt.map((at) => ({
      alertname: "TemporalWorkerErrors",
      severity: "critical" as const,
      labels: { environment: "temporal/prod" },
      activeAt: at,
    })),
    evidence: { workflows: 3 },
  };
}

test("a host retirement keeps a still-watching watch's clock (W1, W2)", async () => {
  const { workerA, workerC, accepted } = await watchingPool();
  const retired = await retire(workerA, workerC.buildId);
  expect(retired.monitorState).toBe("watching");
  expect(retired.startedAt?.getTime()).toBeGreaterThan(acceptedAt.getTime());
  // The evidence window spans the watch since the original acceptance.
  expect(await suite.delivery.watchingMonitors()).toMatchObject([
    { deploymentId: retired.id, acceptedAt: acceptedAt.toISOString() },
  ]);
  expect(
    await suite.delivery.monitorStatus(accepted.environmentId),
  ).toMatchObject({
    deploymentId: retired.id,
    claimedAt: claimedAt.toISOString(),
    state: "watching",
    observations: 0,
  });
  // An alarm active before the original claim stays pre-existing.
  const { observation: preExisting } = await suite.delivery.observeMonitor(
    retired.id,
    observation([beforeClaim]),
    testExecutor,
  );
  expect(preExisting.outcome).toBe("watching");
  // One that fired after the original claim counts, though it predates the
  // retirement's own claim.
  const { observation: counted } = await suite.delivery.observeMonitor(
    retired.id,
    observation([sinceClaim]),
    testExecutor,
  );
  expect(counted.outcome).toBe("alarmed");
});

test("a chain of host retirements keeps the original watch (W1)", async () => {
  const { workerA, workerB, workerC, accepted } = await watchingPool();
  const first = await retire(workerA, workerC.buildId);
  const { observation: watching } = await suite.delivery.observeMonitor(
    first.id,
    observation(),
    testExecutor,
  );
  expect(watching.outcome).toBe("watching");
  const second = await retire(workerB, workerC.buildId);
  expect(second).toMatchObject({
    previousAcceptedDeploymentId: first.id,
    monitorState: "watching",
  });
  expect(await suite.delivery.watchingMonitors()).toMatchObject([
    { deploymentId: second.id, acceptedAt: acceptedAt.toISOString() },
  ]);
  // Observations stay attached to the retirement that recorded them (V3),
  // while monitor status spans the carried watch across host retirements (W1).
  expect(
    await suite.delivery.monitorStatus(accepted.environmentId),
  ).toMatchObject({
    deploymentId: first.id,
    claimedAt: claimedAt.toISOString(),
    state: "watching",
    observations: 1,
    latestObservation: {
      deploymentId: first.id,
      outcome: "watching",
    },
  });
  const { observation: alarmed } = await suite.delivery.observeMonitor(
    second.id,
    observation([sinceClaim]),
    testExecutor,
  );
  expect(alarmed.outcome).toBe("alarmed");
  expect(
    await suite.delivery.monitorStatus(accepted.environmentId),
  ).toMatchObject({
    deploymentId: second.id,
    claimedAt: claimedAt.toISOString(),
    state: "alarmed",
    observations: 2,
    latestObservation: {
      deploymentId: second.id,
      outcome: "alarmed",
    },
  });
});

test("a host retirement after an alarmed watch preserves the anchor's observations in monitorStatus", async () => {
  const { workerA, workerC, accepted } = await watchingPool();
  const { observation: fired } = await suite.delivery.observeMonitor(
    accepted.id,
    observation([sinceClaim]),
    testExecutor,
  );
  expect(fired.outcome).toBe("alarmed");
  const retired = await retire(workerA, workerC.buildId);
  expect(retired).toMatchObject({
    previousAcceptedDeploymentId: accepted.id,
    monitorState: "alarmed",
  });
  expect(
    await suite.delivery.monitorStatus(accepted.environmentId),
  ).toMatchObject({
    deploymentId: accepted.id,
    claimedAt: claimedAt.toISOString(),
    state: "alarmed",
    observations: 1,
    latestObservation: {
      deploymentId: accepted.id,
      outcome: "alarmed",
      alarms: [expect.objectContaining({ alertname: "TemporalWorkerErrors" })],
    },
  });
});

test("an accepted retirement from before model v2 anchors its own unmonitored watch", async () => {
  const { workerA, workerB, env } = await suite.fixture.acceptedPool();
  const retired = await retire(workerA, workerB.buildId);
  // The v2 migration renamed `retire-worker` rows without a predecessor and
  // settled the accepted one unmonitored.
  await suite.cluster.database.deployment.update({
    where: { id: retired.id },
    data: { previousAcceptedDeploymentId: null, monitorState: "unmonitored" },
  });
  expect(await suite.delivery.monitorStatus(env.id)).toMatchObject({
    deploymentId: retired.id,
    claimedAt: retired.startedAt?.toISOString(),
    state: "unmonitored",
  });
});
