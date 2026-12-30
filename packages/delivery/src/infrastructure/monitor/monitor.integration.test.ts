import { beforeEach, describe, expect, test } from "vitest";
import { recipeFromPipeline } from "#shared/model/recipe-adapter.ts";
import {
  MonitorObservationInputSchema,
  type MonitorPolicySchema,
} from "#shared/model/monitor-contract.ts";
import { deliveryMetrics } from "#server/metrics.ts";
import {
  acceptedDeployment,
  useDeliveryFixture,
} from "#testing/delivery-fixture.ts";
import { createTestApp } from "#testing/http-app.ts";
import {
  arcadePipeline,
  arcadeRegistration,
  publishCiRunner,
} from "#testing/model-fixture.ts";
import { testExecutor, testOperator, testPublisher } from "#testing/seed.ts";
import { z } from "zod";

const pipeline = arcadePipeline;
const context = useDeliveryFixture({ registration: arcadeRegistration });

async function declareMonitoredRecipe(
  policy: z.infer<typeof MonitorPolicySchema>,
) {
  await publishCiRunner(context.delivery);
  const recipe = recipeFromPipeline(pipeline);
  if (recipe.kind !== "kubernetes-application")
    throw new Error("arcade converts to a Kubernetes application recipe");
  await context.cluster.database.pipeline.create({
    data: {
      id: "arcade/3",
      definition: {
        ...recipe,
        oracle: {
          ...recipe.oracle,
          monitor: {
            component: "image:arcade",
            alarms: {
              matchers: { environment: "arcade/prod" },
              severities: ["critical"],
            },
            evidence: [
              {
                key: "requests",
                query:
                  'sum(increase(http_requests_total{version="$version"}[$window]))',
                threshold: 100,
              },
            ],
            policy,
          },
        },
      },
    },
  });
  await context.cluster.database.environment.update({
    where: { id: "arcade/prod" },
    data: { pipelineRevisionId: "arcade/3", automatic: false },
  });
}

async function environmentRow() {
  return context.cluster.database.environment.findUniqueOrThrow({
    where: { id: "arcade/prod" },
  });
}

async function publish(number: number) {
  const build = await context.delivery.publish(
    {
      requestId: `publish/${String(number)}`,
      serviceId: "arcade",
      sourceRevision: String(number).repeat(40),
      ciUrl: `https://woodpecker.sjer.red/repos/1/pipeline/${String(number)}`,
      verifiedAt: new Date().toISOString(),
      artifacts: [
        {
          id: `image/${String(number)}`,
          component: "image:arcade",
          kind: "image",
          uri: "docker.io/shepherdjerred/arcade",
          version: `1.0.${String(number)}`,
          digest: `sha256:${String(number).repeat(64)}`,
        },
      ],
    },
    testPublisher,
    { repositoryId: 1, pipelineNumber: number },
  );
  await context.delivery.qualify(build.buildId, "verified", testExecutor);
  const sets = await context.cluster.database.versionSet.findMany({
    where: { serviceId: "arcade" },
    orderBy: { revision: "desc" },
  });
  const [newest] = sets;
  if (newest === undefined) throw new Error("No set composed");
  return newest.id;
}

function deployAndAccept(versionSetId: string, approve = false) {
  return acceptedDeployment(context, versionSetId, approve);
}

/**
 * Record an accepted unapproved `retire-host` deployment carrying the monitor
 * state of the deployment it follows (H1, W1). Backdates `previous` slightly
 * when needed so `previous.finishedAt < retired.finishedAt < Date.now()`,
 * ensuring later deployments always sort strictly after the retirement.
 */
async function acceptRetireHost(previousId: string) {
  const db = context.cluster.database;
  const previous = await db.deployment.findUniqueOrThrow({
    where: { id: previousId },
  });
  const env = await db.environment.findUniqueOrThrow({
    where: { id: previous.environmentId },
  });
  const retiredAt = new Date(Date.now() - 1000);
  const previousAt = new Date(retiredAt.getTime() - 1000);
  if ((previous.finishedAt?.getTime() ?? 0) >= retiredAt.getTime()) {
    await db.deployment.update({
      where: { id: previous.id },
      data: {
        createdAt: previousAt,
        startedAt: previousAt,
        finishedAt: previousAt,
      },
    });
  }
  const retired = await db.deployment.create({
    data: {
      id: crypto.randomUUID(),
      requestId: `retire/${crypto.randomUUID()}`,
      environmentId: previous.environmentId,
      serviceId: previous.serviceId,
      versionSetRevisionId: previous.versionSetRevisionId,
      previousAcceptedVersionSetRevisionId: previous.versionSetRevisionId,
      previousAcceptedDeploymentId: previous.id,
      pipelineRevisionId: previous.pipelineRevisionId,
      configurationId: previous.configurationId,
      catalogRevision: previous.catalogRevision,
      expectedGeneration: env.generation,
      kind: "retire-host",
      automatic: true,
      status: "succeeded",
      requestedBy: testExecutor.id,
      monitorState: previous.monitorState,
      monitorSettledAt: previous.monitorSettledAt,
      monitorAlarmedAt: previous.monitorAlarmedAt,
      createdAt: retiredAt,
      startedAt: retiredAt,
      finishedAt: retiredAt,
    },
  });
  await db.environment.update({
    where: { id: env.id },
    data: { acceptedDeploymentId: retired.id },
  });
  return retired;
}

function firing(activeAt: string) {
  return {
    alertname: "ArcadeErrors",
    severity: "critical" as const,
    labels: { environment: "arcade/prod" },
    activeAt,
  };
}

/**
 * One observation. A `critical` alarm became active now, after the claim; a
 * `standing` one has been active since before it (ALERTS_FOR_STATE).
 */
function observation(input: {
  requests: number;
  critical?: boolean;
  standing?: boolean;
}) {
  return {
    observedAt: new Date().toISOString(),
    window: "5m",
    alarms: [
      ...(input.critical === true ? [firing(new Date().toISOString())] : []),
      ...(input.standing === true ? [firing("2026-01-01T00:00:00Z")] : []),
    ],
    evidence: { requests: input.requests },
  };
}

describe("monitor (4.19)", () => {
  beforeEach(async () => {
    await context.cluster.database.deployment.deleteMany({});
  });

  test("acceptance watches until the evidence threshold settles it (W1, W4)", async () => {
    await declareMonitoredRecipe("automatic");
    const accepted = await deployAndAccept(context.fixture.versionSet.id);
    const [watching] = await context.delivery.watchingMonitors();
    expect(watching).toMatchObject({
      deploymentId: accepted.id,
      environmentId: "arcade/prod",
      artifact: { component: "image:arcade", version: "1.0.0" },
    });
    expect(
      await context.delivery.observeMonitor(
        accepted.id,
        observation({ requests: 10 }),
        testExecutor,
      ),
    ).toMatchObject({
      observation: {
        id: `${accepted.id}/monitor/1`,
        deploymentId: accepted.id,
        outcome: "watching",
        window: "5m",
      },
    });
    expect(
      await context.delivery.observeMonitor(
        accepted.id,
        observation({ requests: 150 }),
        testExecutor,
      ),
    ).toMatchObject({
      observation: { id: `${accepted.id}/monitor/2`, outcome: "settled" },
    });
    const claimed = await context.cluster.database.deployment.findUniqueOrThrow(
      { where: { id: accepted.id } },
    );
    expect(await context.delivery.monitorStatus("arcade/prod")).toMatchObject({
      deploymentId: accepted.id,
      // The hub separates pre-existing alarms by the same claim instant (W2).
      claimedAt: claimed.startedAt?.toISOString(),
      state: "settled",
      policy: "automatic",
      observations: 2,
      monitor: { component: "image:arcade", policy: "automatic" },
      latestObservation: {
        id: `${accepted.id}/monitor/2`,
        evidence: { requests: 150 },
      },
    });
    await expect(
      context.delivery.observeMonitor(
        accepted.id,
        observation({ requests: 1 }),
        testExecutor,
      ),
    ).rejects.toThrow(/watching monitor/u);
    const evidence = await context.cluster.database.evidence.findMany({
      where: { deploymentId: accepted.id, kind: "monitor" },
    });
    expect(evidence).toHaveLength(1);
    expect(await deliveryMetrics(context.cluster.database)).toContain(
      'delivery_monitor_state{environment="arcade/prod",state="settled",promotion_source="false"} 1',
    );
  });

  test("the monitor of an unknown environment is not found", async () => {
    await expect(
      context.delivery.monitorStatus("no-such/environment"),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  test("an alarm under automatic policy restores the last settled selection (W2, D3)", async () => {
    await declareMonitoredRecipe("automatic");
    const baseline = await deployAndAccept(context.fixture.versionSet.id);
    await context.delivery.observeMonitor(
      baseline.id,
      observation({ requests: 500 }),
      testExecutor,
    );
    const newer = await deployAndAccept(await publish(2));
    const alarmed = await context.delivery.observeMonitor(
      newer.id,
      observation({ requests: 500, critical: true }),
      testExecutor,
    );
    expect(alarmed).toMatchObject({
      observation: { outcome: "alarmed" },
      policy: "automatic",
    });
    const env = await environmentRow();
    const newerSet =
      await context.cluster.database.versionSet.findUniqueOrThrow({
        where: { id: newer.versionSetRevisionId },
      });
    expect(env.automaticSuppressedThroughRevision).toBe(newerSet.revision);
    const rollback = await context.delivery.requestMonitorRollback(
      newer.id,
      testExecutor,
    );
    expect(rollback).toMatchObject({
      kind: "rollback",
      status: "queued",
      restoredDeploymentId: baseline.id,
      versionSetRevisionId: baseline.versionSetRevisionId,
    });
    // Idempotent on the alarmed deployment.
    const again = await context.delivery.requestMonitorRollback(
      newer.id,
      testExecutor,
    );
    expect(again?.id).toBe(rollback?.id);
    expect(
      await context.cluster.database.evidence.count({
        where: { deploymentId: newer.id, kind: "alarm" },
      }),
    ).toBe(1);
  });

  test("a restoration under required approval carries the restored selection's approver (H5)", async () => {
    await declareMonitoredRecipe("automatic");
    await context.cluster.database.environment.update({
      where: { id: "arcade/prod" },
      data: { approvalPolicy: "required" },
    });
    const baseline = await deployAndAccept(context.fixture.versionSet.id, true);
    await context.delivery.observeMonitor(
      baseline.id,
      observation({ requests: 500 }),
      testExecutor,
    );
    const newer = await deployAndAccept(await publish(3), true);
    await context.delivery.observeMonitor(
      newer.id,
      observation({ requests: 0, critical: true }),
      testExecutor,
    );
    const rollback = await context.delivery.requestMonitorRollback(
      newer.id,
      testExecutor,
    );
    expect(rollback?.status).toBe("queued");
    const approval = await context.cluster.database.approval.findUniqueOrThrow({
      where: { deploymentId: rollback?.id ?? "" },
    });
    expect(approval).toMatchObject({
      status: "granted",
      actor: testOperator.id,
      restorationOfDeploymentId: baseline.id,
    });
  });

  test("hold policy and a missing settled candidate hold the environment for an operator", async () => {
    await declareMonitoredRecipe("hold");
    const accepted = await deployAndAccept(context.fixture.versionSet.id);
    await context.delivery.observeMonitor(
      accepted.id,
      observation({ requests: 0, critical: true }),
      testExecutor,
    );
    expect(
      await context.delivery.requestMonitorRollback(accepted.id, testExecutor),
    ).toBeNull();
    const held = await context.cluster.database.pipeline.findUniqueOrThrow({
      where: { id: "arcade/3" },
    });
    await context.cluster.database.pipeline.update({
      where: { id: "arcade/3" },
      data: {
        definition: JSON.parse(
          JSON.stringify(held.definition).replace(
            '"policy":"hold"',
            '"policy":"automatic"',
          ),
        ),
      },
    });
    expect(
      await context.delivery.requestMonitorRollback(accepted.id, testExecutor),
    ).toBeNull();
    expect(
      await context.cluster.database.audit.count({
        where: { entityId: accepted.id, action: "monitor.held" },
      }),
    ).toBe(1);
    expect(await context.delivery.monitorStatus("arcade/prod")).toMatchObject({
      state: "alarmed",
    });
  });
});

describe("restoration and monitor status across host retirements", () => {
  beforeEach(async () => {
    await context.cluster.database.deployment.deleteMany({});
  });

  test.each([
    {
      label: "after the release already settled",
      settleOn: "baseline" as const,
      buildNumber: 5,
    },
    {
      label: "while the retirement itself settles the carried watch",
      settleOn: "retirement" as const,
      buildNumber: 6,
    },
  ])(
    "restoration ignores unapproved retire-host rows $label (W1, H5, W2)",
    async ({ settleOn, buildNumber }) => {
      const db = context.cluster.database;
      await declareMonitoredRecipe("automatic");
      await db.environment.update({
        where: { id: "arcade/prod" },
        data: { approvalPolicy: "required" },
      });
      const baseline = await deployAndAccept(
        context.fixture.versionSet.id,
        true,
      );
      if (settleOn === "baseline") {
        await context.delivery.observeMonitor(
          baseline.id,
          observation({ requests: 500 }),
          testExecutor,
        );
      }
      const retired = await acceptRetireHost(baseline.id);
      if (settleOn === "retirement") {
        await context.delivery.observeMonitor(
          retired.id,
          observation({ requests: 500 }),
          testExecutor,
        );
      }
      const newer = await deployAndAccept(await publish(buildNumber), true);
      const newerRow = await db.deployment.findUniqueOrThrow({
        where: { id: newer.id },
      });
      expect(retired.finishedAt?.getTime()).toBeLessThan(
        newerRow.finishedAt?.getTime() ?? 0,
      );
      await context.delivery.observeMonitor(
        newer.id,
        observation({ requests: 0, critical: true }),
        testExecutor,
      );
      const rollback = await context.delivery.requestMonitorRollback(
        newer.id,
        testExecutor,
      );
      expect(rollback).toMatchObject({
        kind: "rollback",
        status: "queued",
        restoredDeploymentId: baseline.id,
        versionSetRevisionId: baseline.versionSetRevisionId,
      });
      const granted = await db.approval.findUniqueOrThrow({
        where: { deploymentId: rollback?.id ?? "" },
      });
      expect(granted).toMatchObject({
        status: "granted",
        actor: testOperator.id,
        restorationOfDeploymentId: baseline.id,
      });
      expect(
        await db.audit.count({
          where: { entityId: newer.id, action: "monitor.held" },
        }),
      ).toBe(0);
    },
  );

  test("a recorded monitor.held stops repeated hold ticks across reconciles and host retirements", async () => {
    await declareMonitoredRecipe("automatic");
    const accepted = await deployAndAccept(context.fixture.versionSet.id);
    await context.delivery.observeMonitor(
      accepted.id,
      observation({ requests: 0, critical: true }),
      testExecutor,
    );
    // First reconcile records one hold decision because no earlier settled target exists.
    const firstTick = await context.delivery.reconcile(
      ["arcade/prod"],
      testExecutor,
    );
    expect(firstTick.deployments).toEqual([]);
    expect(
      await context.cluster.database.audit.count({
        where: { entityId: accepted.id, action: "monitor.held" },
      }),
    ).toBe(1);
    // A subsequent host retirement carries the alarmed watch; reconcile and
    // direct rollback calls must short-circuit on the anchor's hold decision
    // without writing another monitor.held audit entry.
    const retired = await acceptRetireHost(accepted.id);
    const secondTick = await context.delivery.reconcile(
      ["arcade/prod"],
      testExecutor,
    );
    expect(secondTick.deployments).toEqual([]);
    expect(
      await context.delivery.requestMonitorRollback(retired.id, testExecutor),
    ).toBeNull();
    expect(
      await context.cluster.database.audit.count({
        where: { action: "monitor.held" },
      }),
    ).toBe(1);
    // monitorStatus still surfaces the anchor's observations and firing alarm.
    expect(await context.delivery.monitorStatus("arcade/prod")).toMatchObject({
      deploymentId: accepted.id,
      state: "alarmed",
      observations: 1,
      latestObservation: {
        deploymentId: accepted.id,
        outcome: "alarmed",
        alarms: [expect.objectContaining({ alertname: "ArcadeErrors" })],
      },
    });
  });
});

describe("an alarm while writes are paused (W2)", () => {
  beforeEach(async () => {
    await context.cluster.database.deployment.deleteMany({});
  });

  test("an alarm while writes are paused is restored by the first reconcile after they resume (W2)", async () => {
    await declareMonitoredRecipe("automatic");
    const baseline = await deployAndAccept(context.fixture.versionSet.id);
    await context.delivery.observeMonitor(
      baseline.id,
      observation({ requests: 500 }),
      testExecutor,
    );
    const newer = await deployAndAccept(await publish(2));
    let writes = false;
    const token = "disposable-monitor-executor-credential";
    const app = createTestApp(context.delivery, {
      machineCredentials: [{ token, principal: testExecutor }],
      writesEnabled: () => Promise.resolve(writes),
    });
    const post = (path: string, body: unknown) =>
      app.request(path, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
    const rollbacks = () =>
      context.cluster.database.deployment.findMany({
        where: { environmentId: "arcade/prod", kind: "rollback" },
      });
    // The observation is a result, so the paused API records the alarm,
    // but the route requests no rollback while writes are paused.
    const observed = await post(
      `/api/v1/deployments/${encodeURIComponent(newer.id)}/monitor/observations`,
      observation({ requests: 500, critical: true }),
    );
    expect(observed.status).toBe(200);
    const alarmed = await context.cluster.database.deployment.findUniqueOrThrow(
      {
        where: { id: newer.id },
      },
    );
    expect(alarmed.monitorState).toBe("alarmed");
    // The dispatch tick's reconcile is refused while paused.
    const paused = await post("/api/v1/reconcile", {});
    expect(paused.ok).toBe(false);
    expect(await rollbacks()).toEqual([]);
    // The alarmed acceptance is the durable obligation: the first reconcile
    // after writes resume requests its rollback, and later ones add none.
    writes = true;
    const resumed = await post("/api/v1/reconcile", {});
    expect(resumed.status).toBe(200);
    const [rollback, ...others] = await rollbacks();
    expect(others).toEqual([]);
    expect(rollback).toMatchObject({
      status: "queued",
      restoredDeploymentId: baseline.id,
    });
    expect(
      z.object({ deployments: z.array(z.string()) }).parse(await resumed.json())
        .deployments,
    ).toContain(rollback?.id);
    const again = await post("/api/v1/reconcile", {});
    expect(again.status).toBe(200);
    expect(await rollbacks()).toHaveLength(1);
  });
});

describe("alarm activation against the claim (W2)", () => {
  beforeEach(async () => {
    await context.cluster.database.deployment.deleteMany({});
  });

  test("an alarm active before the claim is recorded as pre-existing and neither rolls back nor blocks settlement", async () => {
    await declareMonitoredRecipe("automatic");
    const accepted = await deployAndAccept(context.fixture.versionSet.id);
    const before = await environmentRow();
    const suppressed = before.automaticSuppressedThroughRevision;
    const standing = await context.delivery.observeMonitor(
      accepted.id,
      observation({ requests: 500, standing: true }),
      testExecutor,
    );
    expect(standing.observation.outcome).toBe("settled");
    expect(standing.observation.alarms).toHaveLength(1);
    const alarms = await context.cluster.database.evidence.findMany({
      where: { deploymentId: accepted.id, kind: "alarm" },
    });
    expect(alarms.map((entry) => JSON.parse(entry.summary))).toEqual([
      expect.objectContaining({
        alertname: "ArcadeErrors",
        activeAt: "2026-01-01T00:00:00Z",
        preExisting: true,
      }),
    ]);
    const env = await environmentRow();
    expect(env.automaticSuppressedThroughRevision).toBe(suppressed);
    expect(
      await context.delivery.requestMonitorRollback(accepted.id, testExecutor),
    ).toBeNull();
  });

  test("an alarm that became active after the claim counts against the deployment", async () => {
    await declareMonitoredRecipe("hold");
    const accepted = await deployAndAccept(context.fixture.versionSet.id);
    const observed = await context.delivery.observeMonitor(
      accepted.id,
      observation({ requests: 500, standing: true, critical: true }),
      testExecutor,
    );
    expect(observed.observation.outcome).toBe("alarmed");
    const alarms = await context.cluster.database.evidence.findMany({
      where: { deploymentId: accepted.id, kind: "alarm" },
    });
    const PreExisting = z.object({ preExisting: z.boolean() });
    expect(
      alarms
        .map((entry) => PreExisting.parse(JSON.parse(entry.summary)))
        .map((entry) => entry.preExisting)
        .toSorted((left, right) => Number(left) - Number(right)),
    ).toEqual([false, true]);
  });

  test("an alarm without an activation time is refused", () => {
    expect(() =>
      MonitorObservationInputSchema.parse({
        ...observation({ requests: 1 }),
        alarms: [
          {
            alertname: "ArcadeErrors",
            severity: "critical",
            labels: {},
          },
        ],
      }),
    ).toThrow();
  });
});

describe("self-heal drift (T4)", () => {
  beforeEach(async () => {
    await context.cluster.database.deployment.deleteMany({});
  });

  test("self-heals after acceptance are drift evidence of the accepted deployment (T4)", async () => {
    await declareMonitoredRecipe("hold");
    const accepted = await deployAndAccept(context.fixture.versionSet.id);
    expect(await context.delivery.selfHealing()).toEqual([
      expect.objectContaining({
        deploymentId: accepted.id,
        environmentId: "arcade/prod",
        application: "arcade",
        project: "default",
      }),
    ]);
    const drift = {
      observedAt: new Date().toISOString(),
      application: "arcade",
      startedAt: "2026-10-21T01:00:00Z",
      phase: "Succeeded",
      revision: "1.0.0",
      resources: ["apps/Deployment/arcade/arcade"],
    };
    await context.delivery.recordDrift(accepted.id, drift, testExecutor);
    await context.delivery.recordDrift(accepted.id, drift, testExecutor);
    expect(
      await context.cluster.database.evidence.count({
        where: { deploymentId: accepted.id, kind: "drift" },
      }),
    ).toBe(1);
    const acceptedDetail = await context.delivery.detail(accepted.id);
    expect(acceptedDetail.selfHeals).toBe(true);
    // The adapter never self-heals a self-hosted service's target (T4).
    await context.cluster.database.service.update({
      where: { id: "arcade" },
      data: { selfHosted: true },
    });
    expect(await context.delivery.selfHealing()).toEqual([]);
    await context.cluster.database.service.update({
      where: { id: "arcade" },
      data: { selfHosted: false },
    });
    const newer = await deployAndAccept(await publish(4));
    await expect(
      context.delivery.recordDrift(accepted.id, drift, testExecutor),
    ).rejects.toThrow(/accepted deployment only/u);
    expect(newer.id).not.toBe(accepted.id);
  });

  test("each Application of an accepted compound recipe self-heals and is watched (T4)", async () => {
    await declareMonitoredRecipe("hold");
    const accepted = await deployAndAccept(context.fixture.versionSet.id);
    const application = recipeFromPipeline(pipeline);
    if (application.kind !== "kubernetes-application")
      throw new Error("arcade converts to a Kubernetes application recipe");
    const worker = {
      ...application,
      application: { ...application.application, name: "arcade-worker" },
      steps: application.steps.map((step) => ({
        ...step,
        instance: "application:arcade-worker",
      })),
    };
    await context.cluster.database.pipeline.update({
      where: { id: accepted.pipelineRevisionId },
      data: {
        definition: {
          kind: "compound",
          subRecipes: [
            { instance: "application:arcade", definition: application },
            { instance: "application:arcade-worker", definition: worker },
          ],
        },
      },
    });
    const watched = await context.delivery.selfHealing();
    expect(
      watched.map((entry) => [entry.deploymentId, entry.application]),
    ).toEqual([
      [accepted.id, "arcade"],
      [accepted.id, "arcade-worker"],
    ]);
    expect(await context.delivery.detail(accepted.id)).toMatchObject({
      selfHeals: true,
    });
    // A self-hosted service's compound targets never self-heal either.
    await context.cluster.database.service.update({
      where: { id: "arcade" },
      data: { selfHosted: true },
    });
    expect(await context.delivery.selfHealing()).toEqual([]);
    expect(await context.delivery.detail(accepted.id)).toMatchObject({
      selfHeals: false,
    });
  });
});
