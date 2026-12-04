import { expect, test } from "vitest";
import { recipeFromPipeline } from "#shared/model/recipe-adapter.ts";
import { RecipeDefinitionSchema } from "#shared/model/recipe-contract.ts";
import { deliveryWorkflowId } from "#shared/contract.ts";
import { useDeliveryFixture } from "#testing/delivery-fixture.ts";
import {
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
) {
  const { set } = await publishVerifiedSet(context, {
    requestId: `publish/${serviceId}/${String(pipelineNumber)}`,
    serviceId,
    pipelineNumber,
    sourceRevision: pipelineNumber.toString(16).padStart(40, "0"),
    artifacts: [
      {
        id: `${serviceId}/chart/${String(pipelineNumber)}`,
        component: `chart:${appName}`,
        kind: "chart",
        uri: Object.values(context.fixture.versionSet.components)[0]!.uri,
        version: "1.0.0",
        digest: `sha256:${pipelineNumber.toString(16).padStart(64, "0")}`,
      },
    ],
  });
  return set;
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
  const db = context.cluster.database;
  await registerTestService(db, serviceId);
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
  const envId = `${serviceId}/prod`;
  await db.pipeline.create({ data: { id: `${serviceId}/1`, definition } });
  await db.configuration.create({
    data: { id: `${serviceId}/1`, content: {} },
  });
  await db.environment.create({
    data: {
      id: envId,
      serviceId,
      name: "prod",
      application: appName,
      pipelineRevisionId: `${serviceId}/1`,
      declaredConfigurationId: `${serviceId}/1`,
      ...(options.requireApproval === true
        ? { approvalPolicy: "required" }
        : {}),
    },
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

  // 4. Queue both a self-hosted release (delivery-control-plane/prod) and a new ordinary release (birmel/prod).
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

  const ordinaryEnv = await registerNamedApp("birmel", "birmel", {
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

async function queueNamedApp(
  serviceId: string,
  pipelineNumber: number,
  requireApproval = false,
) {
  const { envId, set } = await registerNamedApp(serviceId, serviceId, {
    pipelineNumber,
    requireApproval,
  });
  return context.delivery.createDeployment(
    {
      requestId: `ordinary-turn/${serviceId}`,
      environmentId: envId,
      versionSetRevisionId: set.id,
      expectedGeneration: 0,
      kind: "deploy",
    },
    testOperator,
  );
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

test("one oldest submitted ordinary request claims between each pair of successful self-hosted releases", async () => {
  await publishCiRunner(context.delivery);
  const initial = await queueNamedApp("temporal", 101);
  const successors = [
    await queueNamedApp("delivery", 102),
    await queueNamedApp("delivery-control-plane", 103),
    await queueNamedApp("argocd", 104),
  ];
  await claimNamed(initial);
  const ordinary = [
    await queueNamedApp("sjer-red", 105),
    await queueNamedApp("starlight", 106),
    await queueNamedApp("storm-stats", 107),
  ];
  for (const row of ordinary) await submit(row);
  await expect(claimNamed(ordinary[0]!)).rejects.toMatchObject({
    code: "BUSY",
    message: expect.stringMatching(/holds the dispatch barrier/u),
  });

  let current = initial;
  for (const [index, oldest] of ordinary.entries()) {
    const next = successors[index]!;
    await succeedNamed(current);
    await expect(claimNamed(next)).rejects.toMatchObject(reservedForOrdinary);
    const younger = ordinary[index + 1];
    if (younger === undefined) {
      await claimNamed(oldest);
    } else {
      // The election and ownership use the same lock. A younger request
      // racing the selected request still cannot claim.
      await Promise.all([
        expect(claimNamed(younger)).rejects.toMatchObject({ code: "BUSY" }),
        expect(claimNamed(oldest)).resolves.toMatchObject({
          deployment: { id: oldest.id, status: "running" },
        }),
      ]);
    }
    await expect(claimNamed(next)).rejects.toMatchObject({
      code: "BUSY",
      message: expect.stringContaining(oldest.id),
    });
    await succeedNamed(oldest);
    if (younger !== undefined) {
      // A terminal ordinary start still counts as the turn used.
      await expect(claimNamed(younger)).rejects.toMatchObject({
        code: "BUSY",
        message: expect.stringMatching(/draining running work/u),
      });
    }
    await expect(claimNamed(next)).resolves.toMatchObject({
      deployment: { id: next.id, status: "running" },
    });
    current = next;
  }
});

test("eligible automatic replacements after a clean completion share the same ordinary turn", async () => {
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
  await claimNamed(oldest);
  await succeedNamed(oldest);
  await expect(claimNamed(younger)).rejects.toMatchObject({
    code: "BUSY",
    message: expect.stringMatching(/draining running work/u),
  });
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
