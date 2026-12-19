import { expect, test } from "vitest";
import { recipeFromPipeline } from "#shared/model/recipe-adapter.ts";
import { RecipeDefinitionSchema } from "#shared/model/recipe-contract.ts";
import { deliveryWorkflowId } from "#shared/contract.ts";
import { useDeliveryFixture } from "#testing/delivery-fixture.ts";
import {
  arcadeCompoundRecipe,
  arcadePipeline,
  arcadeRegistration,
  publishCiRunner,
  requestOnProd,
} from "#testing/model-fixture.ts";
import { publishVerifiedSet } from "#testing/published-set.ts";
import { testExecutor, testOperator } from "#testing/seed.ts";
import { registerTestService } from "#testing/services.ts";
import {
  requestStackDeployment,
  savedStackPlan,
  startStackPlan,
} from "#testing/tofu-stack-fixture.ts";

const context = useDeliveryFixture({ registration: arcadeRegistration });

async function publishNamedSet(
  serviceId: string,
  appName: string,
  pipelineNumber: number,
  artifact?: {
    suffix: string;
    component: string;
    kind: "chart" | "archive";
  },
) {
  const entry = artifact ?? {
    suffix: "chart",
    component: `chart:${appName}`,
    kind: "chart" as const,
  };
  const { set } = await publishVerifiedSet(context, {
    requestId: `publish/${serviceId}/${String(pipelineNumber)}`,
    serviceId,
    pipelineNumber,
    sourceRevision: pipelineNumber.toString(16).padStart(40, "0"),
    artifacts: [
      {
        id: `${serviceId}/${entry.suffix}/${String(pipelineNumber)}`,
        component: entry.component,
        kind: entry.kind,
        uri: Object.values(context.fixture.versionSet.components)[0]!.uri,
        version: "1.0.0",
        digest: `sha256:${pipelineNumber.toString(16).padStart(64, "0")}`,
      },
    ],
  });
  return set;
}

async function createTestEnvironment(options: {
  serviceId: string;
  definition: ReturnType<typeof RecipeDefinitionSchema.parse>;
  application?: string;
  requireApproval?: boolean;
}) {
  const db = context.cluster.database;
  await registerTestService(db, options.serviceId);
  const envId = `${options.serviceId}/prod`;
  const revisionId = `${options.serviceId}/1`;
  await db.pipeline.create({
    data: { id: revisionId, definition: options.definition },
  });
  await db.configuration.create({ data: { id: revisionId, content: {} } });
  await db.environment.create({
    data: {
      id: envId,
      serviceId: options.serviceId,
      name: "prod",
      ...(options.application === undefined
        ? {}
        : { application: options.application }),
      pipelineRevisionId: revisionId,
      declaredConfigurationId: revisionId,
      ...(options.requireApproval === true
        ? { approvalPolicy: "required" }
        : {}),
    },
  });
  return envId;
}

async function registerNamedApp(
  serviceId: string,
  appName: string,
  options: {
    pipelineNumber: number;
    requireApproval?: boolean;
    recipeOverride?: (
      base: ReturnType<typeof recipeFromPipeline>,
    ) => Record<string, unknown>;
  },
) {
  const base = recipeFromPipeline(arcadePipeline);
  if (base.kind !== "kubernetes-application")
    throw new Error("Expected kubernetes-application recipe");
  const renamed = {
    ...base,
    application: {
      ...base.application,
      name: appName,
      source:
        "chart" in base.application.source
          ? { ...base.application.source, chart: appName }
          : base.application.source,
    },
    chartComponent: `chart:${appName}` as const,
    artifactParameters: {},
    steps: base.steps.map((step) => ({
      ...step,
      instance: `application:${appName}`,
    })),
    oracle: { ...base.oracle, monitor: undefined },
  };
  const definition = RecipeDefinitionSchema.parse(
    options.recipeOverride === undefined
      ? renamed
      : options.recipeOverride(renamed),
  );
  const envId = await createTestEnvironment({
    serviceId,
    definition,
    application: appName,
    ...(options.requireApproval === undefined
      ? {}
      : { requireApproval: options.requireApproval }),
  });
  return {
    envId,
    set: await publishNamedSet(serviceId, appName, options.pipelineNumber),
  };
}

test("ordinary queued claims pause for an admissible queued self-hosted release while in-flight work finishes, and human-gated waiters do not starve it (AI-572)", async () => {
  await publishCiRunner(context.delivery);
  const db = context.cluster.database;
  await db.pipeline.create({
    data: {
      id: "arcade/model",
      definition: recipeFromPipeline(arcadePipeline),
    },
  });
  await db.environment.update({
    where: { id: "arcade/prod" },
    data: { pipelineRevisionId: "arcade/model", automatic: false },
  });

  // 1. An ordinary deployment (arcade/prod) is actively running.
  const inFlight = await requestOnProd(context, "deploy");
  await context.delivery.claim(inFlight.id, testExecutor);

  // 2. A tofu stack is parked at step-approve awaiting a human saved-plan decision.
  const { deployment: parkedTofu, buildId } =
    await requestStackDeployment(context);
  await startStackPlan(context, parkedTofu.id);
  const plan = savedStackPlan(parkedTofu.id, buildId);
  await context.delivery.recordTofuPlan(plan, testExecutor);
  await context.delivery.stage(
    parkedTofu.id,
    {
      key: "step-plan",
      status: "succeeded",
      operationId: plan.receipt.nativeJob.name,
      message: JSON.stringify(plan.receipt.nativeJob),
      evidence: [],
    },
    testExecutor,
  );
  await context.delivery.stage(
    parkedTofu.id,
    {
      key: "step-approve",
      status: "running",
      operationId: parkedTofu.id,
      message: "step-approve: running",
      evidence: [],
    },
    testExecutor,
  );

  // 3. An operator-run deployment is parked at step-attestation awaiting operator attestations.
  const operatorApp = await registerNamedApp("delivery-data", "delivery-data", {
    pipelineNumber: 92,
    recipeOverride: (wrapped) => ({
      kind: "operator-run",
      wrapped,
      stages: ["apply-safety", "sync"],
    }),
  });
  const parkedOperator = await context.delivery.createDeployment(
    {
      requestId: "operator-run/parked",
      environmentId: operatorApp.envId,
      versionSetRevisionId: operatorApp.set.id,
      expectedGeneration: 0,
      kind: "operator-run",
    },
    testOperator,
  );
  await context.delivery.claim(parkedOperator.id, testExecutor);
  await context.delivery.stage(
    parkedOperator.id,
    {
      key: "step-attestation",
      status: "running",
      operationId: parkedOperator.id,
      message: "step-attestation: running",
      evidence: [],
    },
    testExecutor,
  );

  // 4. Queue both a self-hosted release (delivery-control-plane/prod) and a new ordinary release (feeds/prod).
  const controlPlaneEnv = await registerNamedApp(
    "delivery-control-plane",
    "delivery-control-plane",
    { pipelineNumber: 93 },
  );
  const selfHosted = await context.delivery.createDeployment(
    {
      requestId: "self-hosted/drain",
      environmentId: controlPlaneEnv.envId,
      versionSetRevisionId: controlPlaneEnv.set.id,
      expectedGeneration: 0,
      kind: "deploy",
    },
    testOperator,
  );

  const ordinaryEnv = await registerNamedApp("feeds", "feeds", {
    pipelineNumber: 94,
  });
  const queuedOrdinary = await context.delivery.createDeployment(
    {
      requestId: "ordinary/behind-drain",
      environmentId: ordinaryEnv.envId,
      versionSetRevisionId: ordinaryEnv.set.id,
      expectedGeneration: 0,
      kind: "deploy",
    },
    testOperator,
  );

  // Self-hosted waits ONLY on the active in-flight deployment (arcade/prod), not the human-gated waiters.
  await expect(
    context.delivery.claim(selfHosted.id, testExecutor),
  ).rejects.toMatchObject({
    code: "BUSY",
    message: expect.stringMatching(/arcade\/prod/u),
  });

  // Drain mode refuses the new ordinary queued deployment so running work drains to zero.
  await expect(
    context.delivery.claim(queuedOrdinary.id, testExecutor),
  ).rejects.toMatchObject({
    code: "BUSY",
    message: expect.stringMatching(/draining running work/u),
  });

  // The already-running in-flight deployment still re-claims/fences and finishes cleanly.
  await expect(
    context.delivery.claim(inFlight.id, testExecutor),
  ).resolves.toMatchObject({
    deployment: { id: inFlight.id, status: "running" },
  });
  await context.delivery.finish(
    inFlight.id,
    {
      status: "succeeded",
      message: "Completed in-flight release",
      observedRevisionId: inFlight.versionSetRevisionId,
      recoveryRequired: false,
      evidence: [
        { kind: "reconciliation", summary: "synced" },
        { kind: "acceptance", summary: "healthy" },
      ],
    },
    testExecutor,
  );

  // Even with step-approve and step-attestation still running, the self-hosted release claims immediately!
  const claimedSelfHosted = await context.delivery.claim(
    selfHosted.id,
    testExecutor,
  );
  expect(claimedSelfHosted.deployment.status).toBe("running");

  await context.delivery.finish(
    selfHosted.id,
    {
      status: "succeeded",
      message: "Self-hosted release completed",
      observedRevisionId: selfHosted.versionSetRevisionId,
      recoveryRequired: false,
      evidence: [
        { kind: "reconciliation", summary: "synced" },
        { kind: "acceptance", summary: "healthy" },
      ],
    },
    testExecutor,
  );

  // Once the self-hosted release finishes, the queued ordinary release claims.
  const claimedOrdinary = await context.delivery.claim(
    queuedOrdinary.id,
    testExecutor,
  );
  expect(claimedOrdinary.deployment.status).toBe("running");
});

test("an inadmissible queued self-hosted deployment does not block the prerequisite it waits on (AI-572)", async () => {
  await publishCiRunner(context.delivery);
  const db = context.cluster.database;
  const prereqEnv = await registerNamedApp("prereq-svc", "prereq-svc", {
    pipelineNumber: 95,
  });
  const selfHostedEnv = await registerNamedApp("temporal", "temporal", {
    pipelineNumber: 96,
  });
  await db.prerequisiteEdge.create({
    data: {
      dependentId: selfHostedEnv.envId,
      prerequisiteId: prereqEnv.envId,
      rule: "any-accepted",
    },
  });

  const selfHosted = await context.delivery.createDeployment(
    {
      requestId: "self-hosted/unmet-prereq",
      environmentId: selfHostedEnv.envId,
      versionSetRevisionId: selfHostedEnv.set.id,
      expectedGeneration: 0,
      kind: "deploy",
    },
    testOperator,
  );
  const prereq = await context.delivery.createDeployment(
    {
      requestId: "prereq/needed-first",
      environmentId: prereqEnv.envId,
      versionSetRevisionId: prereqEnv.set.id,
      expectedGeneration: 0,
      kind: "deploy",
    },
    testOperator,
  );

  await expect(
    context.delivery.claim(selfHosted.id, testExecutor),
  ).rejects.toMatchObject({ code: "BUSY" });

  // Because selfHosted is waiting on prereq-svc/prod, drain mode does not block prereq-svc/prod.
  const claimedPrereq = await context.delivery.claim(prereq.id, testExecutor);
  expect(claimedPrereq.deployment.status).toBe("running");
});

/** Records one executor stage of a claimed deployment. */
async function recordGateStage(
  deploymentId: string,
  key: string,
  status: "running" | "succeeded",
  message = `${key}: ${status}`,
) {
  return context.delivery.stage(
    deploymentId,
    {
      key,
      status,
      operationId: `${deploymentId}:${key}`,
      message,
      evidence: [],
    },
    testExecutor,
  );
}

/**
 * arcade/prod shaped like minecraft/tsmc: a compound whose second sub-recipe
 * leads with a players-offline gate. The first sub-recipe has already synced,
 * and the gate is running while players stay connected.
 */
async function parkAtPlayersOffline() {
  const compound = arcadeCompoundRecipe();
  const [companion, server] = compound.subRecipes;
  const serverRecipe = server?.definition;
  if (serverRecipe?.kind !== "kubernetes-application")
    throw new Error("Expected a Kubernetes sub-recipe");
  const definition = RecipeDefinitionSchema.parse({
    ...compound,
    subRecipes: [
      companion,
      {
        ...server,
        definition: {
          ...serverRecipe,
          steps: [
            {
              kind: "players-offline",
              instance: "application:arcade-server",
            },
            ...serverRecipe.steps,
          ],
        },
      },
    ],
  });
  const db = context.cluster.database;
  await db.pipeline.create({ data: { id: "arcade/gated", definition } });
  await db.environment.update({
    where: { id: "arcade/prod" },
    data: { pipelineRevisionId: "arcade/gated", automatic: false },
  });
  const deployment = await requestOnProd(context, "deploy");
  await context.delivery.claim(deployment.id, testExecutor);
  for (const key of ["sub1-step-apply-safety", "sub1-step-sync"])
    await recordGateStage(deployment.id, key, "succeeded");
  await recordGateStage(
    deployment.id,
    "sub2-step-players-offline",
    "running",
    "sub2-step-players-offline: waiting for 2 player(s) to leave",
  );
  return deployment;
}

/** A claimed streambot/prod deployment whose leading stream-idle gate is running. */
async function parkAtStreamIdle() {
  const app = await registerNamedApp("streambot", "media", {
    pipelineNumber: 97,
    recipeOverride: (base) => {
      if (base.kind !== "kubernetes-application")
        throw new Error("Expected a Kubernetes recipe");
      return {
        ...base,
        steps: [
          {
            kind: "stream-idle",
            instance: "application:media",
            holdLimitMinutes: 180,
          },
          ...base.steps,
        ],
      };
    },
  });
  const deployment = await queueOrdinaryDeploy(
    "streambot",
    app.envId,
    app.set.id,
  );
  await context.delivery.claim(deployment.id, testExecutor);
  await recordGateStage(deployment.id, "step-stream-idle", "running");
  return deployment;
}

async function queueSelfHosted(serviceId: string, pipelineNumber: number) {
  const env = await registerNamedApp(serviceId, serviceId, { pipelineNumber });
  return context.delivery.createDeployment(
    {
      requestId: `self-hosted/${serviceId}`,
      environmentId: env.envId,
      versionSetRevisionId: env.set.id,
      expectedGeneration: 0,
      kind: "deploy",
    },
    testOperator,
  );
}

const holdsBarrier = {
  code: "BUSY",
  message: expect.stringMatching(/holds the dispatch barrier/u),
};

test("a deployment parked at an external-condition gate does not hold the self-hosted drain, and its gate cannot settle while the barrier is held (D8)", async () => {
  await publishCiRunner(context.delivery);
  const players = await parkAtPlayersOffline();
  const stream = await parkAtStreamIdle();
  const selfHosted = await queueSelfHosted("delivery-control-plane", 98);

  // Both gates only re-read their condition, so the self-hosted release
  // claims at once instead of draining behind them.
  await expect(
    context.delivery.claim(selfHosted.id, testExecutor),
  ).resolves.toMatchObject({
    deployment: { id: selfHosted.id, status: "running" },
  });

  // The gates keep waiting, and renew their leases, under the barrier ...
  await expect(
    recordGateStage(
      players.id,
      "sub2-step-players-offline",
      "running",
      "sub2-step-players-offline: waiting for 1 player(s) to leave",
    ),
  ).resolves.toMatchObject({ status: "running" });
  // ... but neither settles and goes on to sync while it is held.
  await expect(
    recordGateStage(players.id, "sub2-step-players-offline", "succeeded"),
  ).rejects.toMatchObject(holdsBarrier);
  await expect(
    recordGateStage(stream.id, "step-stream-idle", "succeeded"),
  ).rejects.toMatchObject(holdsBarrier);
  const db = context.cluster.database;
  expect(
    await db.stage.findMany({
      where: {
        deploymentId: { in: [players.id, stream.id] },
        key: { in: ["sub2-step-players-offline", "step-stream-idle"] },
      },
      select: { key: true, status: true },
      orderBy: { key: "asc" },
    }),
  ).toEqual([
    { key: "step-stream-idle", status: "running" },
    { key: "sub2-step-players-offline", status: "running" },
  ]);

  await succeedNamed(selfHosted);
  await expect(
    recordGateStage(players.id, "sub2-step-players-offline", "succeeded"),
  ).resolves.toMatchObject({ status: "succeeded" });
  await expect(
    recordGateStage(stream.id, "step-stream-idle", "succeeded"),
  ).resolves.toMatchObject({ status: "succeeded" });
  // A replayed settlement stays idempotent whoever holds the barrier.
  const next = await queueSelfHosted("temporal", 99);
  await expect(
    recordGateStage(players.id, "sub2-step-players-offline", "succeeded"),
  ).resolves.toMatchObject({ status: "succeeded" });
  // Past its gate, the deployment is ordinary running work the drain waits on.
  await expect(
    context.delivery.claim(next.id, testExecutor),
  ).rejects.toMatchObject({
    code: "BUSY",
    message: expect.stringContaining(players.id),
  });
});

test("only a deployment whose sole running stage is an external-condition gate is exempt from the self-hosted drain (D8)", async () => {
  await publishCiRunner(context.delivery);
  const players = await parkAtPlayersOffline();
  // A suite named after a gate is still an in-cluster test stage.
  const suite = await queueNamedApp("lookalike", 100);
  await context.delivery.claim(suite.id, testExecutor);
  await recordGateStage(suite.id, "sub2-test-step-players-offline", "running");
  const selfHosted = await queueSelfHosted("argocd", 101);
  await expect(
    context.delivery.claim(selfHosted.id, testExecutor),
  ).rejects.toMatchObject({
    code: "BUSY",
    message: expect.not.stringContaining(players.id),
  });
  await expect(
    context.delivery.claim(selfHosted.id, testExecutor),
  ).rejects.toMatchObject({
    message: expect.stringContaining(suite.id),
  });
  await succeedNamed(suite);

  // A gate running beside another step is not parked.
  await recordGateStage(players.id, "sub2-step-apply-safety", "running");
  await expect(
    context.delivery.claim(selfHosted.id, testExecutor),
  ).rejects.toMatchObject({
    code: "BUSY",
    message: expect.stringContaining(players.id),
  });
});

async function queueOrdinaryDeploy(
  serviceId: string,
  environmentId: string,
  versionSetRevisionId: string,
) {
  return context.delivery.createDeployment(
    {
      requestId: `ordinary-turn/${serviceId}`,
      environmentId,
      versionSetRevisionId,
      expectedGeneration: 0,
      kind: "deploy",
    },
    testOperator,
  );
}

async function queueNamedApp(
  serviceId: string,
  pipelineNumber: number,
  options:
    | boolean
    | {
        requireApproval?: boolean;
        sharedLock?: "platform";
      } = false,
) {
  const requireApproval =
    typeof options === "boolean" ? options : (options.requireApproval ?? false);
  const sharedLock =
    typeof options === "boolean" ? undefined : options.sharedLock;
  const { envId, set } = await registerNamedApp(serviceId, serviceId, {
    pipelineNumber,
    requireApproval,
    ...(sharedLock === undefined
      ? {}
      : { recipeOverride: (base) => ({ ...base, sharedLock }) }),
  });
  return queueOrdinaryDeploy(serviceId, envId, set.id);
}

async function queueStaticSiteApp(
  serviceId: string,
  bucket: string,
  pipelineNumber: number,
) {
  const definition = RecipeDefinitionSchema.parse({
    kind: "static-site",
    archiveComponent: "archive:site",
    bucket,
    immutablePrefixes: [],
    extraExcludes: [],
    entrypoints: ["index.html"],
    verification: { url: "https://example.com", expectedStatus: 200 },
  });
  const envId = await createTestEnvironment({ serviceId, definition });
  const set = await publishNamedSet(serviceId, serviceId, pipelineNumber, {
    suffix: "site",
    component: "archive:site",
    kind: "archive",
  });
  return queueOrdinaryDeploy(serviceId, envId, set.id);
}

async function submit(deployment: { id: string }) {
  await context.delivery.submitted(
    deployment.id,
    deliveryWorkflowId(deployment.id),
  );
}

async function claimNamed(deployment: { id: string }) {
  return context.delivery.claim(deployment.id, testExecutor);
}

async function succeedNamed(deployment: {
  id: string;
  versionSetRevisionId: string;
}) {
  return context.delivery.finish(
    deployment.id,
    {
      status: "succeeded",
      message: "Release completed",
      observedRevisionId: deployment.versionSetRevisionId,
      recoveryRequired: false,
      evidence: [
        { kind: "reconciliation", summary: "synced" },
        { kind: "acceptance", summary: "healthy" },
      ],
    },
    testExecutor,
  );
}

const reservedForOrdinary = {
  code: "BUSY",
  message: expect.stringMatching(/has the next claim/u),
};

test("a bounded full-concurrency wave of oldest submitted ordinary requests claims between each pair of successful self-hosted releases", async () => {
  await publishCiRunner(context.delivery);
  const initial = await queueNamedApp("temporal", 101);
  const firstSuccessor = await queueNamedApp("delivery", 102);
  const secondSuccessor = await queueNamedApp("delivery-control-plane", 103);
  await claimNamed(initial);
  const ordinary = [
    await queueNamedApp("sjer-red", 105),
    await queueNamedApp("starlight", 106),
    await queueNamedApp("storm-stats", 107),
    await queueNamedApp("feeds", 108),
    await queueNamedApp("hub", 109),
  ];
  for (const row of ordinary) await submit(row);
  const firstWave = ordinary.slice(0, 4);
  const overflow = ordinary[4]!;
  await expect(claimNamed(firstWave[0]!)).rejects.toMatchObject({
    code: "BUSY",
    message: expect.stringMatching(/holds the dispatch barrier/u),
  });

  // After the first self-hosted release completes cleanly, up to `concurrency` (4)
  // oldest eligible ordinary requests claim in parallel while the 5th is held back.
  await succeedNamed(initial);
  await expect(claimNamed(firstSuccessor)).rejects.toMatchObject({
    ...reservedForOrdinary,
    message: expect.stringContaining(firstWave[0]!.id),
  });
  await expect(claimNamed(overflow)).rejects.toMatchObject({
    ...reservedForOrdinary,
    message: expect.stringContaining(firstWave[0]!.id),
  });

  // The election and ownership use the same lock. The 5th request racing the
  // 4-slot wave still cannot claim, while all 4 wave members claim in parallel.
  await Promise.all([
    expect(claimNamed(overflow)).rejects.toMatchObject({ code: "BUSY" }),
    ...firstWave.map((member) =>
      expect(claimNamed(member)).resolves.toMatchObject({
        deployment: { id: member.id, status: "running" },
      }),
    ),
  ]);
  await expect(claimNamed(overflow)).rejects.toMatchObject({
    code: "BUSY",
    message: expect.stringMatching(/draining running work/u),
  });
  await expect(claimNamed(firstSuccessor)).rejects.toMatchObject({
    code: "BUSY",
    message: expect.stringContaining(firstWave[0]!.id),
  });

  for (const member of firstWave) await succeedNamed(member);
  // Terminal ordinary starts in the wave still count toward the concurrency cap.
  await expect(claimNamed(overflow)).rejects.toMatchObject({
    code: "BUSY",
    message: expect.stringMatching(/draining running work/u),
  });
  await expect(claimNamed(firstSuccessor)).resolves.toMatchObject({
    deployment: { id: firstSuccessor.id, status: "running" },
  });

  // After the next self-hosted release succeeds, the remaining ordinary request
  // claims in the following wave before the final self-hosted release runs.
  await succeedNamed(firstSuccessor);
  await expect(claimNamed(secondSuccessor)).rejects.toMatchObject({
    ...reservedForOrdinary,
    message: expect.stringContaining(overflow.id),
  });
  await expect(claimNamed(overflow)).resolves.toMatchObject({
    deployment: { id: overflow.id, status: "running" },
  });
  await expect(claimNamed(secondSuccessor)).rejects.toMatchObject({
    code: "BUSY",
    message: expect.stringContaining(overflow.id),
  });
  await succeedNamed(overflow);
  await expect(claimNamed(secondSuccessor)).resolves.toMatchObject({
    deployment: { id: secondSuccessor.id, status: "running" },
  });
});

test("eligible automatic replacements after a clean completion share the same ordinary turn wave", async () => {
  await publishCiRunner(context.delivery);
  const database = context.cluster.database;
  const previous = await queueNamedApp("temporal", 201);
  const next = await queueNamedApp("delivery", 202);
  const services = ["experiments", "hub"];
  const environments: string[] = [];
  for (const [index, serviceId] of services.entries()) {
    const { envId } = await registerNamedApp(serviceId, serviceId, {
      pipelineNumber: 203 + index,
    });
    environments.push(envId);
    await database.environment.update({
      where: { id: envId },
      data: { automatic: true },
    });
  }
  await claimNamed(previous);
  const initial = await context.delivery.reconcile(environments, testExecutor);
  expect(initial.deployments).toHaveLength(2);
  for (const id of initial.deployments) await submit({ id });

  const settled = await succeedNamed(previous);
  const finishedAt = settled.finishedAt;
  if (finishedAt === null || finishedAt === undefined)
    throw new Error("Self-hosted completion did not record its time");
  const latestSets = new Set<string>();
  for (const [index, serviceId] of services.entries()) {
    const set = await publishNamedSet(serviceId, serviceId, 205 + index);
    latestSets.add(set.id);
  }

  const replacement = await context.delivery.reconcile(
    environments,
    testExecutor,
  );
  expect(replacement.deployments).toHaveLength(2);
  for (const id of initial.deployments) {
    expect(
      await database.deployment.findUniqueOrThrow({ where: { id } }),
    ).toMatchObject({ status: "canceled", startedAt: null });
    expect(
      await database.outbox.findUnique({ where: { deploymentId: id } }),
    ).toBeNull();
  }
  for (const id of replacement.deployments) await submit({ id });
  const current = await database.deployment.findMany({
    where: { id: { in: replacement.deployments } },
    include: { outbox: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  expect(new Set(current.map((row) => row.versionSetRevisionId))).toEqual(
    latestSets,
  );
  for (const row of current) {
    if (row.outbox === null) throw new Error("Replacement outbox missing");
    expect(row.outbox.createdAt.getTime()).toBeGreaterThan(
      Date.parse(finishedAt),
    );
  }

  const [oldest, younger] = current;
  if (oldest === undefined || younger === undefined)
    throw new Error("Expected both automatic replacements");
  await expect(claimNamed(next)).rejects.toMatchObject({
    ...reservedForOrdinary,
    message: expect.stringContaining(oldest.id),
  });
  // Both replacements fit in the same full-concurrency ordinary wave (concurrency = 4).
  await Promise.all([
    expect(claimNamed(oldest)).resolves.toMatchObject({
      deployment: { id: oldest.id, status: "running" },
    }),
    expect(claimNamed(younger)).resolves.toMatchObject({
      deployment: { id: younger.id, status: "running" },
    }),
  ]);
  await expect(claimNamed(next)).rejects.toMatchObject({
    code: "BUSY",
    message: expect.stringContaining(oldest.id),
  });
  await succeedNamed(oldest);
  await succeedNamed(younger);
  await expect(claimNamed(next)).resolves.toMatchObject({
    deployment: { id: next.id, status: "running" },
  });
});

test("the ordinary turn ignores unsubmitted and ineligible requests", async () => {
  await publishCiRunner(context.delivery);
  const previous = await queueNamedApp("temporal", 111);
  const next = await queueNamedApp("delivery", 112);
  await claimNamed(previous);
  const unsubmitted = await queueNamedApp("unsubmitted", 113);
  const stale = await queueNamedApp("stale", 114);
  const human = await queueNamedApp("human-gated", 115, true);
  const locked = await queueNamedApp("locked", 116);
  const needsPrerequisite = await queueNamedApp("needs-prerequisite", 117);
  const eligible = await queueNamedApp("eligible", 118);
  for (const row of [stale, locked, needsPrerequisite, eligible])
    await submit(row);
  expect(human.status).toBe("awaiting_approval");

  const db = context.cluster.database;
  await db.environment.update({
    where: { id: stale.environmentId },
    data: { generation: { increment: 1 } },
  });
  await db.targetLock.create({
    data: { instance: "application:locked", deploymentId: unsubmitted.id },
  });
  await db.prerequisiteEdge.create({
    data: {
      dependentId: needsPrerequisite.environmentId,
      prerequisiteId: unsubmitted.environmentId,
      rule: "any-accepted",
    },
  });
  await succeedNamed(previous);
  await expect(claimNamed(next)).rejects.toMatchObject({
    code: "BUSY",
    message: expect.stringContaining(eligible.id),
  });
  await expect(claimNamed(eligible)).resolves.toMatchObject({
    deployment: { id: eligible.id, status: "running" },
  });
});

test("a catalog carry cannot renew an expired ordinary turn", async () => {
  await publishCiRunner(context.delivery);
  const previous = await queueNamedApp("temporal", 121);
  const next = await queueNamedApp("delivery", 122);
  await claimNamed(previous);
  const ordinary = await queueNamedApp("ordinary", 123);
  await submit(ordinary);
  await succeedNamed(previous);
  await expect(claimNamed(next)).rejects.toMatchObject(reservedForOrdinary);

  const database = context.cluster.database;
  const oldBoundary = new Date(Date.now() - 91_000);
  await database.deployment.update({
    where: { id: previous.id },
    data: {
      createdAt: new Date(oldBoundary.getTime() - 2000),
      startedAt: new Date(oldBoundary.getTime() - 1000),
      finishedAt: oldBoundary,
    },
  });
  const carriedAt = new Date();
  await database.deployment.create({
    data: {
      id: "carried-acceptance",
      requestId: "catalog-carry/temporal",
      environmentId: previous.environmentId,
      serviceId: previous.serviceId,
      versionSetRevisionId: previous.versionSetRevisionId,
      pipelineRevisionId: previous.pipelineRevisionId,
      configurationId: previous.configurationId,
      catalogRevision: previous.catalogRevision,
      expectedGeneration: previous.expectedGeneration,
      previousAcceptedDeploymentId: previous.id,
      previousAcceptedVersionSetRevisionId: previous.versionSetRevisionId,
      kind: "carry",
      status: "succeeded",
      requestedBy: testOperator.id,
      startedAt: carriedAt,
      finishedAt: carriedAt,
    },
  });
  await expect(claimNamed(next)).resolves.toMatchObject({
    deployment: { id: next.id, status: "running" },
  });
});

test("a newer failed self-hosted attempt cannot reopen the preceding successful release's turn", async () => {
  await publishCiRunner(context.delivery);
  const previous = await queueNamedApp("temporal", 131);
  const failed = await queueNamedApp("delivery", 132);
  const next = await queueNamedApp("argocd", 133);
  await claimNamed(previous);
  const waiting = await queueNamedApp("waiting", 134);
  await succeedNamed(previous);
  // The outbox was queued, but its Workflow had not yet started.
  await claimNamed(failed);
  await context.delivery.finish(
    failed.id,
    {
      status: "failed",
      message: "Preflight failed before effects",
      recoveryRequired: false,
      evidence: [],
    },
    testExecutor,
  );
  await submit(waiting);
  await expect(claimNamed(next)).resolves.toMatchObject({
    deployment: { id: next.id, status: "running" },
  });
});

test("platform-lock contention limits an ordinary wave to one shared-lock deployment alongside non-platform deployments", async () => {
  await publishCiRunner(context.delivery);
  const previous = await queueNamedApp("temporal", 301);
  const next = await queueNamedApp("delivery", 302);
  await claimNamed(previous);

  const platformFirst = await queueNamedApp("platform-one", 303, {
    sharedLock: "platform",
  });
  const platformSecond = await queueNamedApp("platform-two", 304, {
    sharedLock: "platform",
  });
  const plain = [
    await queueNamedApp("plain-one", 305),
    await queueNamedApp("plain-two", 306),
    await queueNamedApp("plain-three", 307),
  ];
  for (const row of [platformFirst, platformSecond, ...plain])
    await submit(row);

  await succeedNamed(previous);

  // platformSecond conflicts with platformFirst's shared platform lock, so
  // the 4-slot wave selects [platformFirst, plain-one, plain-two, plain-three].
  await expect(claimNamed(platformSecond)).rejects.toMatchObject({
    ...reservedForOrdinary,
    message: expect.stringContaining(platformFirst.id),
  });
  await Promise.all([
    expect(claimNamed(platformFirst)).resolves.toMatchObject({
      deployment: { id: platformFirst.id, status: "running" },
    }),
    ...plain.map((row) =>
      expect(claimNamed(row)).resolves.toMatchObject({
        deployment: { id: row.id, status: "running" },
      }),
    ),
  ]);
  await expect(claimNamed(platformSecond)).rejects.toMatchObject({
    code: "BUSY",
    message: expect.stringMatching(/draining running work/u),
  });

  await succeedNamed(platformFirst);
  for (const row of plain) await succeedNamed(row);

  // All 4 wave slots were consumed, so platformSecond stays in drain mode and next claims.
  await expect(claimNamed(platformSecond)).rejects.toMatchObject({
    code: "BUSY",
    message: expect.stringMatching(/draining running work/u),
  });
  await expect(claimNamed(next)).resolves.toMatchObject({
    deployment: { id: next.id, status: "running" },
  });
});

test("a partial ordinary wave lets the queued self-hosted deployment claim immediately once it finishes", async () => {
  await publishCiRunner(context.delivery);
  const previous = await queueNamedApp("temporal", 311);
  const next = await queueNamedApp("delivery", 312);
  await claimNamed(previous);

  // Only 2 eligible ordinary deployments exist while concurrency is 4.
  const first = await queueNamedApp("partial-a", 313);
  const second = await queueNamedApp("partial-b", 314);
  await submit(first);
  await submit(second);

  await succeedNamed(previous);
  await expect(claimNamed(next)).rejects.toMatchObject({
    ...reservedForOrdinary,
    message: expect.stringContaining(first.id),
  });

  await Promise.all([
    expect(claimNamed(first)).resolves.toMatchObject({
      deployment: { id: first.id, status: "running" },
    }),
    expect(claimNamed(second)).resolves.toMatchObject({
      deployment: { id: second.id, status: "running" },
    }),
  ]);
  await expect(claimNamed(next)).rejects.toMatchObject({
    code: "BUSY",
    message: expect.stringContaining(first.id),
  });

  await succeedNamed(first);
  await succeedNamed(second);

  // With no eligible queued ordinary deployment left, next claims right away
  // instead of waiting out the 90s ordinary turn window.
  await expect(claimNamed(next)).resolves.toMatchObject({
    deployment: { id: next.id, status: "running" },
  });
});

test("an ordinary wave skips conflicting target instances and lets non-conflicting deployments fill remaining slots", async () => {
  await publishCiRunner(context.delivery);
  const previous = await queueNamedApp("temporal", 321);
  const next = await queueNamedApp("delivery", 322);
  await claimNamed(previous);

  const siteFirst = await queueStaticSiteApp(
    "site-a",
    "shared-site-bucket",
    323,
  );
  const siteConflicting = await queueStaticSiteApp(
    "site-b",
    "shared-site-bucket",
    324,
  );
  const plain = [
    await queueNamedApp("non-conflict-1", 325),
    await queueNamedApp("non-conflict-2", 326),
    await queueNamedApp("non-conflict-3", 327),
  ];
  for (const row of [siteFirst, siteConflicting, ...plain]) await submit(row);

  await succeedNamed(previous);

  // siteConflicting shares bucket:shared-site-bucket with siteFirst, so the
  // 4-slot wave takes siteFirst + all 3 non-conflicting apps.
  await expect(claimNamed(siteConflicting)).rejects.toMatchObject({
    ...reservedForOrdinary,
    message: expect.stringContaining(siteFirst.id),
  });
  await Promise.all([
    expect(claimNamed(siteFirst)).resolves.toMatchObject({
      deployment: { id: siteFirst.id, status: "running" },
    }),
    ...plain.map((row) =>
      expect(claimNamed(row)).resolves.toMatchObject({
        deployment: { id: row.id, status: "running" },
      }),
    ),
  ]);
  await expect(claimNamed(siteConflicting)).rejects.toMatchObject({
    code: "BUSY",
    message: expect.stringMatching(/draining running work/u),
  });

  await succeedNamed(siteFirst);
  for (const row of plain) await succeedNamed(row);

  await expect(claimNamed(next)).resolves.toMatchObject({
    deployment: { id: next.id, status: "running" },
  });
});
