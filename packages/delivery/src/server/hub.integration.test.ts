import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { audit } from "#infrastructure/delivery-records.ts";
import { createTestDatabase } from "#testing/postgres.ts";
import { seedDelivery, testExecutor, testOperator } from "#testing/seed.ts";
import { createHubTestApp, readChangeFeed } from "#testing/http-app.ts";
import { Delivery } from "#infrastructure/delivery.ts";
import { createChangeListener } from "#infrastructure/change-feed/listener.ts";
import {
  ActivityPageSchema,
  CommitListSchema,
  CommitStatusSchema,
  DeploymentPageSchema,
  EnvironmentDetailSchema,
  EnvironmentPageDetailSchema,
  ExecutionPageSchema,
  ExecutionTraceSchema,
  HubOverviewSchema,
  ServicePipelineSchema,
} from "#shared/hub/hub-contract.ts";
import {
  ArgoRuntimeIntegrationSchema,
  CiRunIntegrationSchema,
  SourceChangeIntegrationSchema,
} from "#shared/hub/integration-contract.ts";

let cluster: Awaited<ReturnType<typeof createTestDatabase>> | undefined;
let database: Awaited<ReturnType<typeof createTestDatabase>>["database"];
let delivery: Delivery;
let fixture: Awaited<ReturnType<typeof seedDelivery>>;
let feed: ReturnType<typeof createChangeListener> | undefined;
let app: ReturnType<typeof createHubTestApp>;
const headers = { "tailscale-user-login": testOperator.id };

async function status(path: string) {
  const response = await app.request(path, { headers });
  return response.status;
}

async function body(path: string): Promise<unknown> {
  const response = await app.request(path, { headers });
  expect(response.status).toBe(200);
  return response.json();
}

/** One audited write in its own domain; pagination and the feed read audit rows only. */
function snapshot(requestId: string) {
  return delivery.database.$transaction((tx) =>
    audit(tx, testOperator, {
      action: "snapshot.imported",
      entityId: requestId,
      requestId,
    }),
  );
}

beforeAll(async () => {
  const created = await createTestDatabase();
  cluster = created;
  database = created.database;
  delivery = new Delivery(database);
  fixture = await seedDelivery(delivery);
  const startedFeed = createChangeListener(created.url);
  feed = startedFeed;
  await startedFeed.start();
  app = createHubTestApp(delivery, startedFeed);
  const deployment = await delivery.createDeployment(
    {
      requestId: "hub-deploy",
      environmentId: "arcade/prod",
      versionSetRevisionId: fixture.versionSet.id,
      expectedGeneration: fixture.environment.generation,
      kind: "deploy",
    },
    testOperator,
  );
  await delivery.claim(deployment.id, testExecutor);
  await delivery.stage(
    deployment.id,
    {
      key: "reconcile",
      status: "running",
      operationId: "hub-op",
      message: "Syncing",
      evidence: [],
    },
    testExecutor,
  );
}, 120_000);

afterAll(async () => {
  await feed?.stop();
  await cluster?.close();
});

describe("hub reads", () => {
  test("hub overview lists services, environments and activity", async () => {
    const hub = HubOverviewSchema.parse(await body("/api/v1/hub"));
    const arcade = hub.services.find((entry) => entry.id === "arcade");
    expect(arcade?.environments[0]).toMatchObject({
      id: "arcade/prod",
      status: "running",
    });
    expect(arcade?.latestBuild?.pipelineNumber).toBe(1);
    expect(arcade?.latestExecution).toMatchObject({
      status: "running",
      build: { id: fixture.publication.buildId },
      deployments: [{ environmentId: "arcade/prod", status: "running" }],
    });
    expect(
      hub.activity.some((entry) => entry.action === "deployment.stage"),
    ).toBe(true);
    expect(hub.tools.length).toBeGreaterThan(0);
  });

  test("service pipeline orders source, build, version and environments", async () => {
    const pipeline = ServicePipelineSchema.parse(
      await body("/api/v1/services/arcade/pipeline"),
    );
    expect(pipeline.stages.map((stage) => stage.kind)).toEqual([
      "source",
      "build",
      "version",
      "environment",
    ]);
    const prod = pipeline.stages[3];
    expect(prod?.status).toBe("running");
    expect(prod?.transition).toMatchObject({
      mode: "automatic",
      enabled: true,
    });
    expect(prod?.actions.map((action) => action.key)).toEqual([
      "deployment",
      "stage:reconcile",
    ]);
    expect(prod?.actions[1]?.startedAt).not.toBeNull();
  });

  test("executions and traces follow one build to its deployment", async () => {
    const executions = ExecutionPageSchema.parse(
      await body("/api/v1/services/arcade/executions"),
    );
    expect(executions.items[0]).toMatchObject({
      status: "running",
      versionSet: { id: fixture.versionSet.id },
    });
    const buildId = fixture.publication.buildId;
    const trace = ExecutionTraceSchema.parse(
      await body(`/api/v1/builds/${encodeURIComponent(buildId)}`),
    );
    expect(trace.artifacts.map((artifact) => artifact.id)).toEqual([
      "arcade-chart",
      "arcade-image",
    ]);
    expect(trace.deployments[0]?.stages[0]?.key).toBe("reconcile");
    const versionTrace = ExecutionTraceSchema.parse(
      await body(
        `/api/v1/versions/${encodeURIComponent(fixture.versionSet.id)}/trace`,
      ),
    );
    expect(versionTrace.build?.id).toBe(buildId);
  });

  test("environment detail and missing records", async () => {
    const detail = EnvironmentDetailSchema.parse(
      await body("/api/v1/environments/arcade%2Fprod"),
    );
    expect(detail.versionSets[0]?.id).toBe(fixture.versionSet.id);
    expect(detail.links[0]?.kind).toBe("argocd");
    // The page's read of the same response names each recent deployment's
    // set revision by number.
    const page = EnvironmentPageDetailSchema.parse(
      await body("/api/v1/environments/arcade%2Fprod"),
    );
    expect(page.deployments.map((row) => row.versionSetRevision)).toEqual([
      fixture.versionSet.revision,
    ]);
    expect(await status("/api/v1/environments/missing%2Fenv")).toBe(404);
    expect(await status("/api/v1/builds/missing")).toBe(404);
    expect(await status("/api/v1/services/not-a-service/pipeline")).toBe(404);
  });
});

describe("hub pagination", () => {
  test("lists paginate with stable opaque cursors", async () => {
    for (let index = 0; index < 26; index += 1)
      await snapshot(`hub-snapshot-${String(index)}`);
    const first = ActivityPageSchema.parse(
      await body("/api/v1/audit?action=snapshot."),
    );
    expect(first.items).toHaveLength(25);
    const cursor = first.nextCursor ?? "";
    expect(cursor).not.toBe("");
    const second = ActivityPageSchema.parse(
      await body(`/api/v1/audit?action=snapshot.&cursor=${cursor}`),
    );
    expect(second.items).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
    const ids = new Set(
      [...first.items, ...second.items].map((entry) => entry.id),
    );
    expect(ids.size).toBe(26);
    expect(await status("/api/v1/audit?cursor=garbage")).toBe(400);
    // Renamed away from `/api/v1/activity` (blocked by EasyPrivacy); no alias remains.
    expect(await status("/api/v1/activity")).toBe(404);
    const deployments = DeploymentPageSchema.parse(
      await body("/api/v1/deployments?environmentId=arcade%2Fprod"),
    );
    expect(deployments.items).toHaveLength(1);
    expect(deployments.items[0]?.versionSetRevision).toBe(
      fixture.versionSet.revision,
    );
  });
});

describe("hub activity", () => {
  test("names each deployment's service, environment and release, and filters to problems and a window", async () => {
    const all = ActivityPageSchema.parse(
      await body("/api/v1/audit?action=deployment."),
    );
    const requested = all.items.find(
      (entry) => entry.action === "deployment.requested",
    );
    expect(requested?.subject).toEqual({
      serviceId: "arcade",
      environmentId: "arcade/prod",
      revision: fixture.versionSet.revision,
    });
    await delivery.database.$transaction((tx) =>
      audit(tx, testOperator, {
        action: "snapshot.restore_failed",
        entityId: "hub-problem",
        requestId: "hub-problem",
      }),
    );
    const problems = ActivityPageSchema.parse(
      await body("/api/v1/audit?problems=only"),
    );
    expect(problems.items.map((entry) => entry.action)).toEqual([
      "snapshot.restore_failed",
    ]);
    expect(problems.items[0]?.subject).toBeNull();
    const recent = ActivityPageSchema.parse(
      await body("/api/v1/audit?within=hour&action=snapshot.restore"),
    );
    expect(recent.items).toHaveLength(1);
    await delivery.database.audit.updateMany({
      where: { entityId: "hub-problem" },
      data: { occurredAt: new Date(Date.now() - 2 * 86_400_000) },
    });
    for (const within of ["hour", "day"])
      expect(
        ActivityPageSchema.parse(
          await body(`/api/v1/audit?within=${within}&action=snapshot.restore`),
        ).items,
      ).toHaveLength(0);
    expect(await status("/api/v1/audit?within=week")).toBe(400);
  });

  test("says why a build failed CI, and links the deployment a worker's retirement was proved for", async () => {
    const deployment = await delivery.database.deployment.findFirstOrThrow();
    await delivery.database.build.update({
      where: { id: fixture.publication.buildId },
      data: { qualificationReason: "CI pipeline 12 failed\nsecond line" },
    });
    await delivery.database.$transaction(async (tx) => {
      await audit(tx, testExecutor, {
        action: "build.failed",
        entityId: fixture.publication.buildId,
        requestId: "hub-build-failed",
      });
      await audit(tx, testExecutor, {
        action: "build.failed",
        entityId: "hub-build-without-reason",
        requestId: "hub-build-failed-silent",
      });
      await audit(tx, testExecutor, {
        action: "worker.retirement_proved",
        entityId: deployment.id,
        requestId: "hub-retirement-proved",
      });
    });
    const page = ActivityPageSchema.parse(
      await body("/api/v1/audit?within=hour"),
    );
    const failed = page.items.filter(
      (entry) => entry.action === "build.failed",
    );
    expect(failed.map((entry) => [entry.entityId, entry.reason])).toEqual(
      expect.arrayContaining([
        [fixture.publication.buildId, "CI pipeline 12 failed"],
        ["hub-build-without-reason", null],
      ]),
    );
    const retired = page.items.find(
      (entry) => entry.action === "worker.retirement_proved",
    );
    expect(retired?.target).toEqual({ kind: "deployment", id: deployment.id });
    expect(retired?.subject?.environmentId).toBe(deployment.environmentId);
  });

  test("names the environment of a worker retirement and recovery, and says why a recovery failed", async () => {
    const deployment = await delivery.database.deployment.findFirstOrThrow();
    await delivery.database.$transaction(async (tx) => {
      await audit(tx, testExecutor, {
        action: "worker.retirement_requested",
        entityId: "hub-worker",
        requestId: "hub-retirement-requested",
        metadata: { deploymentId: deployment.id },
      });
      await audit(tx, testExecutor, {
        action: "worker.recovery_failed",
        entityId: deployment.id,
        requestId: "hub-recovery-failed",
        metadata: { message: "The pool read back a different build\nmore" },
      });
      await audit(tx, testExecutor, {
        action: "worker.recovery_failed",
        entityId: deployment.id,
        requestId: "hub-recovery-failed-silent",
      });
    });
    const page = ActivityPageSchema.parse(
      await body("/api/v1/audit?within=hour"),
    );
    const requested = page.items.find(
      (entry) => entry.action === "worker.retirement_requested",
    );
    expect(requested?.entityId).toBe("hub-worker");
    expect(requested?.subject?.environmentId).toBe(deployment.environmentId);
    const recoveries = page.items.filter(
      (entry) => entry.action === "worker.recovery_failed",
    );
    expect(recoveries.map((entry) => entry.reason)).toEqual(
      expect.arrayContaining(["The pool read back a different build", null]),
    );
    expect(
      recoveries.every(
        (entry) => entry.subject?.environmentId === deployment.environmentId,
      ),
    ).toBe(true);
  });
});

describe("hub integrations", () => {
  test("enrichment reads upstream doubles and caches final answers", async () => {
    const buildId = encodeURIComponent(fixture.publication.buildId);
    const ci = CiRunIntegrationSchema.parse(
      await body(`/api/v1/builds/${buildId}/ci`),
    );
    expect(ci.state).toBe("available");
    if (ci.state === "available")
      expect(ci.data.workflows.map((workflow) => workflow.stage)).toEqual([
        "test",
        "build",
        "test",
        "publish",
      ]);
    const cached = await database.integrationSnapshot.findUnique({
      where: { source_key: { source: "woodpecker", key: "1/1" } },
    });
    expect(cached?.final).toBe(true);
    const source = SourceChangeIntegrationSchema.parse(
      await body(`/api/v1/builds/${buildId}/source`),
    );
    expect(
      source.state === "available" && source.data.pullRequest?.number,
    ).toBe(4242);
    const runtime = ArgoRuntimeIntegrationSchema.parse(
      await body("/api/v1/environments/arcade%2Fprod/runtime"),
    );
    expect(runtime.state === "available" && runtime.data.healthStatus).toBe(
      "Healthy",
    );
  });
});

describe("hub change feed", () => {
  test("streams committed audit events", async () => {
    const text = await readChangeFeed(
      await app.request("/api/v1/events", { headers }),
      () => snapshot("hub-feed-event"),
      (read) => read.includes("event: change"),
    );
    expect(text).toContain('"action":"snapshot.imported"');
    expect(text).toContain('"domain":"snapshot"');
  });
});

/** What a release of arcade/prod is realised by, as the hub reports it. */
async function releaseKind() {
  return EnvironmentDetailSchema.parse(
    await body("/api/v1/environments/arcade%2Fprod"),
  ).releaseKind;
}

describe("hub release kind", () => {
  test("a release realises the declared recipe, before and after an acceptance", async () => {
    const db = delivery.database;
    const original = await db.environment.findUniqueOrThrow({
      where: { id: "arcade/prod" },
    });
    // A catalog change declares an operator-run recipe for the environment.
    await db.pipeline.create({
      data: {
        id: "arcade/operated",
        definition: {
          kind: "operator-run",
          wrapped: {
            kind: "host",
            instance: "host:arcade",
            components: ["image:arcade"],
          },
          stages: ["upgrade"],
        },
      },
    });
    await db.pipeline.create({
      data: {
        id: "arcade/manual",
        definition: { kind: "manual", reason: "v1 deploys" },
      },
    });
    try {
      // A v1 manual pipeline is deployed, as admission reads its stored
      // kind, though the selection view normalises it to operator-run.
      await db.environment.update({
        where: { id: "arcade/prod" },
        data: {
          pipelineRevisionId: "arcade/manual",
          acceptedDeploymentId: null,
        },
      });
      expect(await releaseKind()).toBe("deploy");
      await db.environment.update({
        where: { id: "arcade/prod" },
        data: {
          pipelineRevisionId: "arcade/operated",
          acceptedDeploymentId: null,
        },
      });
      expect(await releaseKind()).toBe("operator-run");
      // A deployment accepted under the earlier recipe does not hold the
      // release to it: the release freezes the declared recipe (4.12).
      const accepted = await db.deployment.findFirstOrThrow({
        where: { environmentId: "arcade/prod" },
      });
      expect(accepted.pipelineRevisionId).toBe(original.pipelineRevisionId);
      await db.environment.update({
        where: { id: "arcade/prod" },
        data: { acceptedDeploymentId: accepted.id },
      });
      expect(await releaseKind()).toBe("operator-run");
    } finally {
      await db.environment.update({
        where: { id: "arcade/prod" },
        data: {
          pipelineRevisionId: original.pipelineRevisionId,
          acceptedDeploymentId: original.acceptedDeploymentId,
        },
      });
    }
  });
});

describe("hub commits", () => {
  test("a commit with a running deployment is deploying", async () => {
    const commit = CommitStatusSchema.parse(
      await body(`/api/v1/commits/${"a".repeat(40)}`),
    );
    expect(commit.verdict).toBe("deploying");
    expect(commit.buildId).toBe(fixture.publication.buildId);
    expect(commit.environments).toMatchObject([
      {
        name: "prod",
        verdict: "deploying",
        liveCount: 0,
        total: 1,
        members: [{ serviceId: "arcade", state: "deploying" }],
      },
    ]);
    expect(commit.changed).toHaveLength(1);
    expect(commit.changed[0]).toMatchObject({
      service: { id: "arcade" },
      verdict: "deploying",
      versionSet: { id: fixture.versionSet.id },
      environments: [{ environmentId: "arcade/prod", state: "deploying" }],
    });
  });

  test("a prefix finds the same commit and the list summarizes it", async () => {
    const prefixed = CommitStatusSchema.parse(
      await body("/api/v1/commits/AAAAAAA"),
    );
    expect(prefixed.sha).toBe("a".repeat(40));
    const list = CommitListSchema.parse(await body("/api/v1/commits"));
    expect(list.items[0]).toMatchObject({
      sha: "a".repeat(40),
      verdict: "deploying",
      changedCount: 1,
      liveCount: 0,
      environments: [{ name: "prod", liveCount: 0, total: 1 }],
      blocker: { service: "Arcade", environment: "prod", state: "deploying" },
    });
  });

  test("an unseen commit is unknown and a malformed one is rejected", async () => {
    const unseen = CommitStatusSchema.parse(
      await body(`/api/v1/commits/${"b".repeat(40)}`),
    );
    expect(unseen).toMatchObject({
      verdict: "unknown",
      buildId: null,
      changed: [],
    });
    expect(await status("/api/v1/commits/not-a-sha")).toBe(400);
  });
});
