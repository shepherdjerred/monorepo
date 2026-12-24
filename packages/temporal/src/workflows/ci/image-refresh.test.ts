import { expect, test } from "vitest";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker, type WorkerOptions } from "@temporalio/worker";
import { ApplicationFailure, CancelledFailure } from "@temporalio/common";
import { imageRefreshJobManifest } from "@shepherdjerred/ops-model/image-refresh-job.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { IMAGE_REFRESH_SCHEDULE } from "#schedules/ci/image-refresh-schedule.ts";
import { CI_SCHEDULES } from "#schedules/ci/definition.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";
import beforePausedWaitHistory from "./fixtures/image-refresh-before-paused-wait.history.json" with { type: "json" };

const IMAGE_REFRESH_WORKFLOWS = new URL("image-refresh.ts", import.meta.url)
  .pathname;

async function workflowWorkerFor(env: TestWorkflowEnvironment) {
  return Worker.create({
    connection: env.nativeConnection,
    taskQueue: TASK_QUEUES.WORKFLOWS,
    workflowBundle: await workflowBundleFor(IMAGE_REFRESH_WORKFLOWS),
  });
}
function activityWorkerFor(
  env: TestWorkflowEnvironment,
  taskQueue: string,
  activities: NonNullable<WorkerOptions["activities"]>,
) {
  return Worker.create({
    connection: env.nativeConnection,
    taskQueue,
    activities,
  });
}

function sourceWorkerFor(
  env: TestWorkflowEnvironment,
  sourceRevision: string,
  sourceCiUrl: string,
) {
  return activityWorkerFor(env, TASK_QUEUES.REPO_AUTOMATION, {
    selectImageRefreshSource: () => ({ sourceRevision, sourceCiUrl }),
  });
}
const fixtureSource = {
  sourceRevision: "a".repeat(40),
  sourceCiUrl: "https://ci.example/repos/1/pipeline/9",
};
function policyMismatch() {
  return ApplicationFailure.nonRetryable(
    "Running image policy differs",
    "DeliveryApi:POLICY_MISMATCH",
  );
}
const defaultDelivery = {
  getActiveImageRefreshIntent: () => null,
  imageRefreshReadiness: () => ({ ready: true, sourcePolicy: "head" }),
  createImageRefreshIntent: (input: { requestId: string }) => ({
    id: input.requestId,
    state: "requested",
    jobUid: null,
  }),
  createImageRefreshJob: (id: string) => ({
    namespace: "delivery-image-refresh-jobs",
    name: "job",
    uid: id,
    specFingerprint: "a".repeat(64),
    requestId: id,
  }),
  bindImageRefreshIntent: () => ({}),
  admitImageRefreshJob: () => ({}),
  describeImageRefreshJob: () => "complete",
};

test("weekly schedule is serialized and starts on the central workflow queue", () => {
  expect(IMAGE_REFRESH_SCHEDULE).toMatchObject({
    id: "image-os-package-refresh-weekly",
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: "SKIP",
  });
  expect(CI_SCHEDULES).toContain(IMAGE_REFRESH_SCHEDULE);
  expect(IMAGE_REFRESH_SCHEDULE.initialPauseNote).toBeUndefined();
});

test("explicit terminal recovery dispatches the exact intent to the Delivery worker", async () => {
  const env = await TestWorkflowEnvironment.createTimeSkipping();
  const workflowWorker = await workflowWorkerFor(env);
  const seen: string[] = [];
  const deliveryWorker = await activityWorkerFor(env, TASK_QUEUES.DELIVERY, {
    recoverTerminalImageRefreshIntent: (id: string) => {
      seen.push(id);
    },
  });
  const deliveryRun = deliveryWorker.run();
  const id = "c0c988d5-1111-4111-8111-111111111111";
  try {
    await workflowWorker.runUntil(
      env.client.workflow.execute("recoverTerminalImageRefreshWorkflow", {
        workflowId: `image-refresh-recovery-${crypto.randomUUID()}`,
        taskQueue: TASK_QUEUES.WORKFLOWS,
        args: [id],
      }),
    );
    expect(seen).toEqual([id]);
  } finally {
    deliveryWorker.shutdown();
    await deliveryRun;
    await env.teardown();
  }
}, 60_000);

/** Run a two-service fleet; `settle` picks each state from the attempts so far. */
async function runTwoServiceFleet(
  settle: (serviceId: string | undefined, attempts: number) => string,
  overrides: NonNullable<WorkerOptions["activities"]> = {},
) {
  const env = await TestWorkflowEnvironment.createTimeSkipping();
  const seen: string[] = [];
  const services = new Map<string, string>();
  const workflowId = `image-refresh-fleet-${crypto.randomUUID()}`;
  const workflowWorker = await workflowWorkerFor(env);
  const repoWorker = await sourceWorkerFor(
    env,
    fixtureSource.sourceRevision,
    fixtureSource.sourceCiUrl,
  );
  const deliveryWorker = await activityWorkerFor(env, TASK_QUEUES.DELIVERY, {
    ...defaultDelivery,
    listImageRefreshServices: () => ["svc-a", "svc-b"],
    createImageRefreshIntent: (input: {
      requestId: string;
      serviceId: string;
    }) => {
      seen.push(input.serviceId);
      services.set(input.requestId, input.serviceId);
      return { id: input.requestId, state: "requested", jobUid: null };
    },
    settleImageRefreshIntent: (id: string) => ({
      state: settle(services.get(id), seen.length),
    }),
    ...overrides,
  });
  const repoRun = repoWorker.run();
  const deliveryRun = deliveryWorker.run();
  try {
    const [outcome] = await Promise.allSettled([
      workflowWorker.runUntil(
        env.client.workflow.execute("runImageRefreshWorkflow", {
          workflowId,
          taskQueue: TASK_QUEUES.WORKFLOWS,
        }),
      ),
    ]);
    await Worker.runReplayHistory(
      { workflowBundle: await workflowBundleFor(IMAGE_REFRESH_WORKFLOWS) },
      await env.client.workflow.getHandle(workflowId).fetchHistory(),
      workflowId,
    );
    return { seen, outcome };
  } finally {
    repoWorker.shutdown();
    deliveryWorker.shutdown();
    await Promise.all([repoRun, deliveryRun]);
    await env.teardown();
  }
}

test.each(["superseded", "canceled"] as const)(
  "fleet stops retrying a service that always settles as %s, then reports it",
  async (blockedState) => {
    const { seen, outcome } = await runTwoServiceFleet((serviceId) =>
      serviceId === "svc-a" ? blockedState : "succeeded",
    );
    expect(outcome).toMatchObject({
      status: "rejected",
      reason: { cause: { message: expect.stringContaining("svc-a") } },
    });
    expect(seen).toEqual([
      "svc-a",
      "svc-b",
      ...Array.from({ length: 6 }, () => "svc-a"),
    ]);
  },
  60_000,
);

test("fleet recovers a service that repeated deployments superseded", async () => {
  const { seen, outcome } = await runTwoServiceFleet((serviceId, attempts) =>
    serviceId === "svc-a" && attempts < 5 ? "superseded" : "succeeded",
  );
  expect(outcome.status).toBe("fulfilled");
  // svc-b already succeeded, so only the blocked service is rebuilt.
  expect(seen).toEqual(["svc-a", "svc-b", "svc-a", "svc-a", "svc-a"]);
}, 60_000);

/** A Job the cluster refuses, as while its image policy is mid-rollout. */
function refusedJobs(refuse: () => boolean) {
  return {
    createImageRefreshJob: (id: string) => {
      if (refuse())
        throw ApplicationFailure.nonRetryable("denied by admission policy");
      return defaultDelivery.createImageRefreshJob(id);
    },
    readImageRefreshJob: () => null,
    getImageRefreshIntent: (id: string) => ({
      id,
      state: "requested",
      jobUid: null,
    }),
    cancelImageRefreshIntent: () => ({}),
  };
}

test("fleet outlives one service's failure and retries it in a later pass", async () => {
  let creates = 0;
  const { seen, outcome } = await runTwoServiceFleet(
    () => "succeeded",
    refusedJobs(() => ++creates === 1),
  );
  expect(outcome.status).toBe("fulfilled");
  expect(seen).toEqual(["svc-a", "svc-b", "svc-a"]);
}, 60_000);

test("fleet finishes a failed service's bound Job before starting another", async () => {
  let held: string | null = null;
  let settles = 0;
  const { seen, outcome } = await runTwoServiceFleet(() => "succeeded", {
    getActiveImageRefreshIntent: () =>
      held === null
        ? null
        : {
            id: held,
            serviceId: "svc-a",
            state: "bound",
            jobNamespace: "delivery-image-refresh-jobs",
            jobName: "job",
            jobUid: held,
            specFingerprint: "a".repeat(64),
          },
    settleImageRefreshIntent: (id: string) => {
      if (++settles === 1) {
        held = id;
        throw ApplicationFailure.nonRetryable(
          "Kubernetes observation is unavailable",
          "DeliveryApi:PAUSED",
        );
      }
      held = null;
      return { state: "succeeded" };
    },
  });
  expect(outcome.status).toBe("fulfilled");
  // svc-a settles from the Job it already ran, so it is never rebuilt.
  expect(seen).toEqual(["svc-a", "svc-b"]);
  expect(settles).toBe(3);
}, 60_000);

test("fleet stops after five failures in a row", async () => {
  const { seen, outcome } = await runTwoServiceFleet(
    () => "succeeded",
    refusedJobs(() => true),
  );
  expect(outcome.status).toBe("rejected");
  expect(seen).toEqual(["svc-a", "svc-b", "svc-a", "svc-b", "svc-a"]);
}, 60_000);

// Delivery replays recent production runs before every worker release, so an
// unguarded change here stops every Temporal worker deployment.
test("replays a production run that failed on PAUSED before the wait existed", async () => {
  await Worker.runReplayHistory(
    { workflowBundle: await workflowBundleFor(IMAGE_REFRESH_WORKFLOWS) },
    beforePausedWaitHistory,
    "image-os-package-refresh-weekly-workflow-2026-12-24T01:42:30Z/service/9",
  );
}, 60_000);

test("fleet waits out a policy rollout and recovers a transiently blocked service", async () => {
  const env = await TestWorkflowEnvironment.createTimeSkipping();
  const seen: string[] = [];
  const services = new Map<string, string>();
  let lists = 0;
  const workflowWorker = await workflowWorkerFor(env);
  const repoWorker = await sourceWorkerFor(
    env,
    fixtureSource.sourceRevision,
    fixtureSource.sourceCiUrl,
  );
  const deliveryWorker = await activityWorkerFor(env, TASK_QUEUES.DELIVERY, {
    ...defaultDelivery,
    listImageRefreshServices: () => {
      if (++lists === 1) throw policyMismatch();
      return ["svc-a", "svc-b"];
    },
    createImageRefreshIntent: (input: {
      requestId: string;
      serviceId: string;
    }) => {
      seen.push(input.serviceId);
      // The rollout lands between svc-b's first and second attempts.
      if (seen.length === 2) throw policyMismatch();
      services.set(input.requestId, input.serviceId);
      return { id: input.requestId, state: "requested", jobUid: null };
    },
    settleImageRefreshIntent: (id: string) => ({
      state:
        services.get(id) === "svc-a" && seen.length === 1
          ? "failed"
          : "succeeded",
    }),
  });
  const repoRun = repoWorker.run();
  const deliveryRun = deliveryWorker.run();
  const workflowId = `image-refresh-rollout-${crypto.randomUUID()}`;
  try {
    await workflowWorker.runUntil(
      env.client.workflow.execute("runImageRefreshWorkflow", {
        workflowId,
        taskQueue: TASK_QUEUES.WORKFLOWS,
      }),
    );
    expect(lists).toBe(2);
    expect(seen).toEqual(["svc-a", "svc-b", "svc-b", "svc-a"]);
    await Worker.runReplayHistory(
      { workflowBundle: await workflowBundleFor(IMAGE_REFRESH_WORKFLOWS) },
      await env.client.workflow.getHandle(workflowId).fetchHistory(),
      workflowId,
    );
  } finally {
    repoWorker.shutdown();
    deliveryWorker.shutdown();
    await Promise.all([repoRun, deliveryRun]);
    await env.teardown();
  }
}, 60_000);

test("a policy rollout that never arrives fails after a bounded wait", async () => {
  const env = await TestWorkflowEnvironment.createTimeSkipping();
  let creates = 0;
  const workflowWorker = await workflowWorkerFor(env);
  const repoWorker = await sourceWorkerFor(
    env,
    fixtureSource.sourceRevision,
    fixtureSource.sourceCiUrl,
  );
  const deliveryWorker = await activityWorkerFor(env, TASK_QUEUES.DELIVERY, {
    ...defaultDelivery,
    createImageRefreshIntent: () => {
      creates++;
      throw policyMismatch();
    },
  });
  const repoRun = repoWorker.run();
  const deliveryRun = deliveryWorker.run();
  try {
    await expect(
      workflowWorker.runUntil(
        env.client.workflow.execute("runImageRefreshServiceWorkflow", {
          args: ["svc"],
          workflowId: `image-refresh-stuck-${crypto.randomUUID()}`,
          taskQueue: TASK_QUEUES.WORKFLOWS,
        }),
      ),
    ).rejects.toThrow();
    expect(creates).toBe(25);
  } finally {
    repoWorker.shutdown();
    deliveryWorker.shutdown();
    await Promise.all([repoRun, deliveryRun]);
    await env.teardown();
  }
}, 60_000);

test("lost Job create response is read back, bound before admission, and replays", async () => {
  const env = await TestWorkflowEnvironment.createTimeSkipping();
  const sourceRevision = "a".repeat(40);
  const sourceCiUrl = "https://ci.example/repos/1/pipeline/9";
  const runnerImage = `docker.io/shepherdjerred/ci-base@sha256:${"b".repeat(64)}`;
  const order: string[] = [];
  let createdId = "";
  let creates = 0;
  const receipt = () => ({
    namespace: "delivery-image-refresh-jobs",
    name: "delivery-refresh-abc",
    uid: "job-uid",
    specFingerprint: "f".repeat(64),
    requestId: createdId,
  });
  const workflowsPath = new URL("image-refresh.ts", import.meta.url).pathname;
  const workflowWorker = await workflowWorkerFor(env);
  const repoWorker = await sourceWorkerFor(env, sourceRevision, sourceCiUrl);
  const deliveryWorker = await activityWorkerFor(env, TASK_QUEUES.DELIVERY, {
    ...defaultDelivery,
    createImageRefreshIntent: (input: { requestId: string }) => {
      createdId = input.requestId;
      return {
        id: createdId,
        sourceRevision,
        sourceCiUrl,
        runnerImage,
        state: "requested",
        jobNamespace: null,
        jobName: null,
        jobUid: null,
        specFingerprint: null,
      };
    },
    createImageRefreshJob: () => {
      creates++;
      throw new Error("response lost");
    },
    readImageRefreshJob: () => {
      order.push("readback");
      return receipt();
    },
    bindImageRefreshIntent: () => {
      order.push("bind");
      return {};
    },
    admitImageRefreshJob: () => {
      order.push("admit");
      return receipt();
    },
    settleImageRefreshIntent: () => ({ state: "succeeded" }),
  });
  const repoRun = repoWorker.run();
  const deliveryRun = deliveryWorker.run();
  const workflowId = `image-refresh-${crypto.randomUUID()}`;
  try {
    await workflowWorker.runUntil(
      env.client.workflow.execute("runImageRefreshServiceWorkflow", {
        args: ["svc"],
        workflowId,
        taskQueue: TASK_QUEUES.WORKFLOWS,
      }),
    );
    expect(creates).toBe(1);
    expect(order).toEqual(["readback", "bind", "admit"]);
    await Worker.runReplayHistory(
      { workflowBundle: await workflowBundleFor(workflowsPath) },
      await env.client.workflow.getHandle(workflowId).fetchHistory(),
    );
  } finally {
    repoWorker.shutdown();
    deliveryWorker.shutdown();
    await Promise.all([repoRun, deliveryRun]);
    await env.teardown();
  }
}, 60_000);

test("lost Job create with no receipt never creates or queues a second Job", async () => {
  const env = await TestWorkflowEnvironment.createTimeSkipping();
  const sourceRevision = "a".repeat(40);
  const sourceCiUrl = "https://ci.example/repos/1/pipeline/9";
  let creates = 0;
  let binds = 0;
  let admits = 0;
  let fences = 0;
  let lateJobStayedUnqueued = false;
  const workflowWorker = await workflowWorkerFor(env);
  const repoWorker = await sourceWorkerFor(env, sourceRevision, sourceCiUrl);
  const deliveryWorker = await activityWorkerFor(env, TASK_QUEUES.DELIVERY, {
    ...defaultDelivery,
    createImageRefreshJob: () => {
      creates++;
      throw new Error("response lost");
    },
    readImageRefreshJob: () => null,
    getImageRefreshIntent: () => ({ state: "requested", jobUid: null }),
    cancelImageRefreshIntent: (id: string) => {
      fences++;
      // A response-lost create can land after the cancel transaction.
      const lateJob = imageRefreshJobManifest({
        intentId: id,
        runnerImage: `docker.io/shepherdjerred/ci-base@sha256:${"b".repeat(64)}`,
      });
      lateJobStayedUnqueued =
        lateJob.spec.suspend &&
        !("kueue.x-k8s.io/queue-name" in lateJob.metadata.labels);
      return { state: "canceled" };
    },
    bindImageRefreshIntent: () => {
      binds++;
    },
    admitImageRefreshJob: () => {
      admits++;
    },
  });
  const repoRun = repoWorker.run();
  const deliveryRun = deliveryWorker.run();
  try {
    let failure: unknown;
    try {
      await workflowWorker.runUntil(
        env.client.workflow.execute("runImageRefreshServiceWorkflow", {
          args: ["svc"],
          workflowId: `image-refresh-missing-${crypto.randomUUID()}`,
          taskQueue: TASK_QUEUES.WORKFLOWS,
        }),
      );
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeDefined();
    expect(lateJobStayedUnqueued).toBe(true);
    expect({ creates, binds, admits, fences }).toEqual({
      creates: 1,
      binds: 0,
      admits: 0,
      fences: 1,
    });
  } finally {
    repoWorker.shutdown();
    deliveryWorker.shutdown();
    await Promise.all([repoRun, deliveryRun]);
    await env.teardown();
  }
}, 60_000);

test("a refused stale-source bind fences the unqueued Job and never admits it", async () => {
  const env = await TestWorkflowEnvironment.createTimeSkipping();
  const sourceRevision = "a".repeat(40);
  const sourceCiUrl = "https://ci.example/repos/1/pipeline/9";
  let canceled = 0;
  let admitted = 0;
  const workflowWorker = await workflowWorkerFor(env);
  const repoWorker = await sourceWorkerFor(env, sourceRevision, sourceCiUrl);
  const deliveryWorker = await activityWorkerFor(env, TASK_QUEUES.DELIVERY, {
    ...defaultDelivery,
    createImageRefreshJob: (id: string) => ({
      namespace: "delivery-image-refresh-jobs",
      name: "job",
      uid: "uid",
      specFingerprint: "a".repeat(64),
      requestId: id,
    }),
    bindImageRefreshIntent: () => {
      throw new Error("source moved");
    },
    getImageRefreshIntent: () => ({ state: "requested", jobUid: null }),
    assertUnqueuedImageRefreshJob: (input: { id: string; uid: string }) => {
      expect(input.uid).toBe("uid");
      return {};
    },
    cancelImageRefreshIntent: () => {
      canceled++;
      return {};
    },
    admitImageRefreshJob: () => {
      admitted++;
    },
  });
  const repoRun = repoWorker.run();
  const deliveryRun = deliveryWorker.run();
  try {
    let failure: unknown;
    try {
      await workflowWorker.runUntil(
        env.client.workflow.execute("runImageRefreshServiceWorkflow", {
          args: ["svc"],
          workflowId: `image-refresh-stale-${crypto.randomUUID()}`,
          taskQueue: TASK_QUEUES.WORKFLOWS,
        }),
      );
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeDefined();
    expect({ canceled, admitted }).toEqual({ canceled: 1, admitted: 0 });
  } finally {
    repoWorker.shutdown();
    deliveryWorker.shutdown();
    await Promise.all([repoRun, deliveryRun]);
    await env.teardown();
  }
}, 60_000);

test("a conclusively superseded service is reported blocked without rebuilding", async () => {
  const env = await TestWorkflowEnvironment.createTimeSkipping();
  const sourceRevision = "a".repeat(40);
  const sourceCiUrl = "https://ci.example/repos/1/pipeline/9";
  const seen: string[] = [];
  let settlements = 0;
  let sourceReads = 0;
  const workflowWorker = await workflowWorkerFor(env);
  const repoWorker = await activityWorkerFor(env, TASK_QUEUES.REPO_AUTOMATION, {
    selectImageRefreshSource: () => ({
      sourceRevision: ++sourceReads < 3 ? sourceRevision : "b".repeat(40),
      sourceCiUrl,
    }),
  });
  const deliveryWorker = await activityWorkerFor(env, TASK_QUEUES.DELIVERY, {
    ...defaultDelivery,
    createImageRefreshIntent: (input: { requestId: string }) => {
      seen.push(input.requestId);
      return { id: input.requestId, state: "requested", jobUid: null };
    },
    settleImageRefreshIntent: () => ({
      state: ++settlements === 1 ? "superseded" : "succeeded",
    }),
  });
  const repoRun = repoWorker.run();
  const deliveryRun = deliveryWorker.run();
  try {
    const result = await workflowWorker.runUntil(
      env.client.workflow.execute("runImageRefreshServiceWorkflow", {
        args: ["svc"],
        workflowId: `image-refresh-restart-${crypto.randomUUID()}`,
        taskQueue: TASK_QUEUES.WORKFLOWS,
      }),
    );
    expect(result).toBe("blocked");
    expect(settlements).toBe(1);
    expect(new Set(seen).size).toBe(1);
    expect(sourceReads).toBe(1);
  } finally {
    repoWorker.shutdown();
    deliveryWorker.shutdown();
    await Promise.all([repoRun, deliveryRun]);
    await env.teardown();
  }
}, 60_000);

test.each(["create", "bind"] as const)(
  "typed source supersession at %s coalesces after safe fencing",
  async (phase) => {
    const env = await TestWorkflowEnvironment.createTimeSkipping();
    const ids: string[] = [];
    let canceled = 0;
    let sourceReads = 0;
    const policies: string[] = [];
    let readinessChecks = 0;
    const workflowWorker = await workflowWorkerFor(env);
    const repoWorker = await activityWorkerFor(
      env,
      TASK_QUEUES.REPO_AUTOMATION,
      {
        selectImageRefreshSource: (policy: string) => {
          sourceReads++;
          policies.push(policy);
          return {
            sourceRevision: (sourceReads < 3 ? "a" : "b").repeat(40),
            sourceCiUrl: "https://ci.example/repos/1/pipeline/9",
          };
        },
      },
    );
    const deliveryWorker = await activityWorkerFor(env, TASK_QUEUES.DELIVERY, {
      getActiveImageRefreshIntent: () => null,
      imageRefreshReadiness: () => ({
        ready: ++readinessChecks > 1,
        sourcePolicy: "verified-ancestor",
      }),
      createImageRefreshIntent: (input: { requestId: string }) => {
        ids.push(input.requestId);
        if (phase === "create" && ids.length === 1)
          throw ApplicationFailure.nonRetryable(
            "source advanced",
            "DeliveryApi:SOURCE_SUPERSEDED",
          );
        return { id: input.requestId, state: "requested", jobUid: null };
      },
      createImageRefreshJob: (id: string) => ({
        namespace: "delivery-image-refresh-jobs",
        name: "job",
        uid: id,
        specFingerprint: "a".repeat(64),
        requestId: id,
      }),
      bindImageRefreshIntent: () => {
        if (phase === "bind" && ids.length === 1)
          throw ApplicationFailure.nonRetryable(
            "source advanced",
            "DeliveryApi:SOURCE_SUPERSEDED",
          );
        return {};
      },
      getImageRefreshIntent: () => ({ state: "requested", jobUid: null }),
      assertUnqueuedImageRefreshJob: () => ({}),
      cancelImageRefreshIntent: () => {
        canceled++;
        return {};
      },
      admitImageRefreshJob: () => ({}),
      describeImageRefreshJob: () => "complete",
      settleImageRefreshIntent: () => ({ state: "succeeded" }),
    });
    const repoRun = repoWorker.run();
    const deliveryRun = deliveryWorker.run();
    try {
      await workflowWorker.runUntil(
        env.client.workflow.execute("runImageRefreshServiceWorkflow", {
          args: ["svc"],
          workflowId: `image-refresh-superseded-${crypto.randomUUID()}`,
          taskQueue: TASK_QUEUES.WORKFLOWS,
        }),
      );
      expect(new Set(ids).size).toBe(2);
      expect(sourceReads).toBe(3);
      expect(policies).toEqual([
        "verified-ancestor",
        "verified-ancestor",
        "verified-ancestor",
      ]);
      expect(readinessChecks).toBe(4);
      expect(canceled).toBe(phase === "bind" ? 1 : 0);
    } finally {
      repoWorker.shutdown();
      deliveryWorker.shutdown();
      await Promise.all([repoRun, deliveryRun]);
      await env.teardown();
    }
  },
  60_000,
);

test.each([
  { refusals: 2, outcome: "succeeded" },
  { refusals: Number.POSITIVE_INFINITY, outcome: "failed" },
])(
  "a paused intent is retried unchanged and $outcome after $refusals refusals",
  async ({ refusals, outcome }) => {
    const env = await TestWorkflowEnvironment.createTimeSkipping();
    const ids: string[] = [];
    let jobs = 0;
    const workflowWorker = await workflowWorkerFor(env);
    const repoWorker = await sourceWorkerFor(
      env,
      fixtureSource.sourceRevision,
      fixtureSource.sourceCiUrl,
    );
    const deliveryWorker = await activityWorkerFor(env, TASK_QUEUES.DELIVERY, {
      ...defaultDelivery,
      createImageRefreshIntent: (input: { requestId: string }) => {
        ids.push(input.requestId);
        if (ids.length <= refusals)
          throw ApplicationFailure.nonRetryable(
            "GitHub source verification unavailable",
            "DeliveryApi:PAUSED",
          );
        return { id: input.requestId, state: "requested", jobUid: null };
      },
      createImageRefreshJob: (id: string) => {
        jobs++;
        return defaultDelivery.createImageRefreshJob(id);
      },
      settleImageRefreshIntent: () => ({ state: "succeeded" }),
    });
    const repoRun = repoWorker.run();
    const deliveryRun = deliveryWorker.run();
    try {
      const run = workflowWorker.runUntil(
        env.client.workflow.execute("runImageRefreshServiceWorkflow", {
          args: ["svc"],
          workflowId: `image-refresh-paused-${crypto.randomUUID()}`,
          taskQueue: TASK_QUEUES.WORKFLOWS,
        }),
      );
      await (outcome === "succeeded"
        ? expect(run).resolves.toBe("succeeded")
        : expect(run).rejects.toThrow());
      expect(new Set(ids).size).toBe(1);
      expect(ids).toHaveLength(outcome === "succeeded" ? 3 : 25);
      expect(jobs).toBe(outcome === "succeeded" ? 1 : 0);
    } finally {
      repoWorker.shutdown();
      deliveryWorker.shutdown();
      await Promise.all([repoRun, deliveryRun]);
      await env.teardown();
    }
  },
  60_000,
);

test("a failed Job is settled before the workflow reports failure", async () => {
  const env = await TestWorkflowEnvironment.createTimeSkipping();
  let settlements = 0;
  const workflowWorker = await workflowWorkerFor(env);
  const repoWorker = await sourceWorkerFor(
    env,
    fixtureSource.sourceRevision,
    fixtureSource.sourceCiUrl,
  );
  const deliveryWorker = await activityWorkerFor(env, TASK_QUEUES.DELIVERY, {
    ...defaultDelivery,
    describeImageRefreshJob: () => "failed",
    settleImageRefreshIntent: () => {
      settlements++;
      return { state: "failed" };
    },
  });
  const repoRun = repoWorker.run();
  const deliveryRun = deliveryWorker.run();
  try {
    const result = await workflowWorker.runUntil(
      env.client.workflow.execute("runImageRefreshServiceWorkflow", {
        args: ["svc"],
        workflowId: `image-refresh-failed-${crypto.randomUUID()}`,
        taskQueue: TASK_QUEUES.WORKFLOWS,
      }),
    );
    expect(result).toBe("blocked");
    expect(settlements).toBe(1);
  } finally {
    repoWorker.shutdown();
    deliveryWorker.shutdown();
    await Promise.all([repoRun, deliveryRun]);
    await env.teardown();
  }
}, 60_000);

test("a later occurrence adopts the bound Job without creating another", async () => {
  const env = await TestWorkflowEnvironment.createTimeSkipping();
  const id = crypto.randomUUID();
  let creates = 0;
  let admitted = 0;
  let settled = 0;
  const workflowWorker = await workflowWorkerFor(env);
  const deliveryWorker = await activityWorkerFor(env, TASK_QUEUES.DELIVERY, {
    getActiveImageRefreshIntent: () => ({
      id,
      serviceId: "svc",
      state: "bound",
      sourceRevision: "a".repeat(40),
      jobNamespace: "delivery-image-refresh-jobs",
      jobName: "existing-job",
      jobUid: "existing-uid",
      specFingerprint: "a".repeat(64),
    }),
    createImageRefreshIntent: () => {
      creates++;
    },
    createImageRefreshJob: () => {
      creates++;
    },
    admitImageRefreshJob: (actual: string) => {
      expect(actual).toBe(id);
      admitted++;
    },
    describeImageRefreshJob: () => "complete",
    settleImageRefreshIntent: (actual: string) => {
      expect(actual).toBe(id);
      settled++;
      return { state: "succeeded" };
    },
  });
  const deliveryRun = deliveryWorker.run();
  try {
    await workflowWorker.runUntil(
      env.client.workflow.execute("runImageRefreshServiceWorkflow", {
        args: ["svc"],
        workflowId: `image-refresh-adopt-${crypto.randomUUID()}`,
        taskQueue: TASK_QUEUES.WORKFLOWS,
      }),
    );
    expect({ creates, admitted, settled }).toEqual({
      creates: 0,
      admitted: 1,
      settled: 1,
    });
  } finally {
    deliveryWorker.shutdown();
    await deliveryRun;
    await env.teardown();
  }
}, 60_000);

test.each(["absent", "suspended", "bound-race", "cancel-race"] as const)(
  "recovery fences an unbound intent with %s Job evidence",
  async (scenario) => {
    const env = await TestWorkflowEnvironment.createTimeSkipping();
    const oldId = crypto.randomUUID();
    let lookups = 0;
    let fences = 0;
    let verifies = 0;
    const creates: string[] = [];
    const worker = await workflowWorkerFor(env);
    const repoWorker = await activityWorkerFor(
      env,
      TASK_QUEUES.REPO_AUTOMATION,
      {
        selectImageRefreshSource: () => ({
          sourceRevision: "a".repeat(40),
          sourceCiUrl: "https://ci.example/repos/1/pipeline/9",
        }),
      },
    );
    const deliveryWorker = await activityWorkerFor(env, TASK_QUEUES.DELIVERY, {
      getActiveImageRefreshIntent: () =>
        ++lookups === 1
          ? { id: oldId, serviceId: "svc", state: "requested", jobUid: null }
          : null,
      getImageRefreshIntent: () =>
        scenario === "bound-race"
          ? { state: "bound", jobUid: "uid" }
          : { state: "requested", jobUid: null },
      readImageRefreshJob: () =>
        scenario === "absent" || scenario === "cancel-race"
          ? null
          : {
              namespace: "delivery-image-refresh-jobs",
              name: "job",
              uid: "uid",
              specFingerprint: "a".repeat(64),
              requestId: oldId,
            },
      assertUnqueuedImageRefreshJob: () => {
        verifies++;
        return {};
      },
      cancelImageRefreshIntent: () => {
        fences++;
        if (scenario === "cancel-race")
          throw ApplicationFailure.nonRetryable("already bound");
        return { state: "canceled" };
      },
      imageRefreshReadiness: () => ({ ready: true, sourcePolicy: "head" }),
      createImageRefreshIntent: (input: { requestId: string }) => ({
        id: input.requestId,
        state: "requested",
        jobUid: null,
      }),
      createImageRefreshJob: (id: string) => {
        creates.push(id);
        return {
          namespace: "delivery-image-refresh-jobs",
          name: "job",
          uid: id,
          specFingerprint: "a".repeat(64),
          requestId: id,
        };
      },
      bindImageRefreshIntent: () => ({}),
      admitImageRefreshJob: () => ({}),
      describeImageRefreshJob: () => "complete",
      settleImageRefreshIntent: () => ({ state: "succeeded" }),
    });
    const repoRun = repoWorker.run();
    const deliveryRun = deliveryWorker.run();
    try {
      let failed = false;
      try {
        await worker.runUntil(
          env.client.workflow.execute("runImageRefreshServiceWorkflow", {
            args: ["svc"],
            workflowId: `image-refresh-recover-${crypto.randomUUID()}`,
            taskQueue: TASK_QUEUES.WORKFLOWS,
          }),
        );
      } catch {
        failed = true;
      }
      expect(failed).toBe(
        scenario === "bound-race" || scenario === "cancel-race",
      );
      expect(fences).toBe(scenario === "bound-race" ? 0 : 1);
      expect(verifies).toBe(scenario === "suspended" ? 1 : 0);
      expect(creates).toHaveLength(
        scenario === "bound-race" || scenario === "cancel-race" ? 0 : 1,
      );
      expect(creates).not.toContain(oldId);
    } finally {
      repoWorker.shutdown();
      deliveryWorker.shutdown();
      await Promise.all([repoRun, deliveryRun]);
      await env.teardown();
    }
  },
  60_000,
);

test("workflow cancellation waits for its bound Job to settle", async () => {
  const env = await TestWorkflowEnvironment.createTimeSkipping();
  let observed!: () => void;
  const observing = new Promise<void>((resolve) => {
    observed = resolve;
  });
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let settlements = 0;
  const workflowWorker = await workflowWorkerFor(env);
  const repoWorker = await sourceWorkerFor(
    env,
    fixtureSource.sourceRevision,
    fixtureSource.sourceCiUrl,
  );
  const deliveryWorker = await activityWorkerFor(env, TASK_QUEUES.DELIVERY, {
    ...defaultDelivery,
    describeImageRefreshJob: async () => {
      observed();
      await finished;
      return "failed";
    },
    settleImageRefreshIntent: () => {
      settlements++;
      return { state: "failed" };
    },
  });
  const repoRun = repoWorker.run();
  const deliveryRun = deliveryWorker.run();
  try {
    await workflowWorker.runUntil(async () => {
      const handle = await env.client.workflow.start(
        "runImageRefreshServiceWorkflow",
        {
          args: ["svc"],
          workflowId: `image-refresh-cancel-${crypto.randomUUID()}`,
          taskQueue: TASK_QUEUES.WORKFLOWS,
        },
      );
      await observing;
      await handle.cancel();
      finish();
      let failure: unknown;
      try {
        await handle.result();
      } catch (error) {
        failure = error;
      }
      expect(failure).toHaveProperty("cause");
      expect(failure).toMatchObject({ cause: expect.any(CancelledFailure) });
      expect(settlements).toBe(1);
    });
  } finally {
    finish();
    repoWorker.shutdown();
    deliveryWorker.shutdown();
    await Promise.all([repoRun, deliveryRun]);
    await env.teardown();
  }
}, 60_000);
