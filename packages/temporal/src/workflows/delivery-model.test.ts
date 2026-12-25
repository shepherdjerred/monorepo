import { ApplicationFailure } from "@temporalio/common";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { describe, expect, it } from "vitest";
import type { DeliveryModelStepResult } from "#shared/delivery-executor.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import {
  createDeliveryWorkers,
  quietDispatchActivities,
} from "#workflows/testing/delivery-workers.ts";
import { setupWorkflowTestEnvironment } from "#workflows/test-support.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

const getEnvironment = setupWorkflowTestEnvironment();

function modelActivities(calls: string[], failStep?: string) {
  return {
    prepareDelivery: () => ({ status: "ready", model: true }),
    planDeliveryModel: () => ({
      keys: ["step-apply-safety", "step-sync", "test-e2e"],
      resumeAt: 1,
      platform: [],
    }),
    renewDeliveryLease: () => {
      calls.push("lease");
    },
    runDeliveryModelStep: (_id: string, key: string) => {
      calls.push(key);
      if (key === failStep) throw new Error(`${key} lost its readback`);
      // The suite waits once, as an operator-run step waits for attestations.
      const waiting = key === "test-e2e" && !calls.includes("waited");
      if (waiting) calls.push("waited");
      return { waiting };
    },
    acceptDeliveryModel: () => {
      calls.push("accept");
      return [{ kind: "acceptance", summary: "oracle passed" }];
    },
    finishDelivery: (_id: string, result: { status: string }) => {
      calls.push(`finish:${result.status}`);
    },
    settleDeliveryModel: () => {
      calls.push("settle");
      return null;
    },
  };
}

/** A settled acceptance, in order; it writes no snapshot. */
const settled = ["accept", "finish:succeeded", "settle"];

/** Replays a recorded history against the production delivery Workflows. */
async function replayDelivery(
  environment: TestWorkflowEnvironment,
  workflowId: string,
) {
  await Worker.runReplayHistory(
    {
      workflowBundle: await workflowBundleFor(
        new URL("delivery.ts", import.meta.url).pathname,
      ),
    },
    await environment.client.workflow.getHandle(workflowId).fetchHistory(),
  );
}

/** The successor executor's activities (D8). */
function successorActivities(calls: string[]) {
  return {
    ...modelActivities(calls),
    claimDeliveryHandoff: () => {
      calls.push("claim");
    },
    failDeliveryHandoff: () => {
      calls.push("fail-handoff");
    },
  };
}

/**
 * A self-hosted deployment's activities (D8): `sync` runs as its sync step,
 * after the step is journaled.
 */
function selfHostedActivities(
  calls: string[],
  sync: () => DeliveryModelStepResult | undefined,
) {
  return {
    ...modelActivities(calls),
    planDeliveryModel: () => ({
      keys: ["step-apply-safety", "step-sync"],
      resumeAt: 0,
      platform: [],
      handoff: true,
    }),
    runDeliveryModelStep: (_id: string, key: string) => {
      calls.push(key);
      return key === "step-sync"
        ? (sync() ?? { waiting: false })
        : { waiting: false };
    },
    handOffDelivery: () => {
      calls.push("handoff");
    },
  };
}

/**
 * The sync step's first `times` attempts are killed by their own worker's
 * shutdown, returning `{ waiting: false, executorReplaced: true }` without
 * failing the Temporal Activity; later attempts read back and settle.
 */
function interruptedSync(calls: string[], times: number) {
  let attempts = 0;
  return (): DeliveryModelStepResult | undefined => {
    attempts++;
    if (attempts > times) return;
    calls.push("replaced");
    return { waiting: false, executorReplaced: true };
  };
}

/**
 * Legacy pre-typed-return replacement behavior where `runDeliveryModelStep`
 * threw `ApplicationFailure` of type `DeliveryExecutorReplaced`; retained so
 * recorded histories continue to replay identically.
 */
function legacyThrownInterruptedSync(calls: string[], times: number) {
  let attempts = 0;
  return (): undefined => {
    attempts++;
    if (attempts > times) return;
    calls.push("replaced");
    throw ApplicationFailure.create({
      type: "DeliveryExecutorReplaced",
      message:
        "The step-sync step was interrupted by its own executor's replacement; it resumes by reading back its request",
    });
  };
}

async function executeDeployment(
  environment: TestWorkflowEnvironment,
  workflowId: string,
) {
  await environment.client.workflow.execute("deliveryDeploymentWorkflow", {
    workflowId,
    taskQueue: TASK_QUEUES.DELIVERY_WORKFLOWS,
    args: [{ deploymentId: "deployment-7" }],
  });
}

/** A model tofu recipe whose steps run on the platform queue (section 5). */
async function runTofuRecipe(
  environment: TestWorkflowEnvironment,
  calls: string[],
  platformStep: (key: string) => { waiting: boolean },
) {
  const { workflows, activities } = await createDeliveryWorkers(environment, {
    ...modelActivities(calls),
    planDeliveryModel: () => ({
      keys: ["step-plan", "step-approve", "step-apply"],
      resumeAt: 0,
      platform: ["step-plan", "step-approve", "step-apply"],
    }),
    settleDeliveryModel: () => {
      calls.push("settle");
      return null;
    },
  });
  const platform = await Worker.create({
    connection: environment.nativeConnection,
    namespace: "default",
    taskQueue: TASK_QUEUES.DELIVERY_PLATFORM,
    activities: {
      runDeliveryModelPlatformStep: (_id: string, key: string) => {
        calls.push(`platform:${key}`);
        return platformStep(key);
      },
    },
  });
  await workflows.runUntil(
    activities.runUntil(
      platform.runUntil(
        environment.client.workflow.execute("deliveryDeploymentWorkflow", {
          workflowId: `model-tofu-${crypto.randomUUID()}`,
          taskQueue: TASK_QUEUES.DELIVERY_WORKFLOWS,
          args: [{ deploymentId: "deployment-7" }],
        }),
      ),
    ),
  );
}

describe("Delivery model step executor (T3)", () => {
  it("resumes at the first unsettled step, renews the lease before each, then accepts and settles", async () => {
    const environment = getEnvironment();
    const calls: string[] = [];
    const { workflows, activities } = await createDeliveryWorkers(
      environment,
      modelActivities(calls),
    );
    const workflowId = `model-delivery-${crypto.randomUUID()}`;
    await workflows.runUntil(
      activities.runUntil(
        environment.client.workflow.execute("deliveryDeploymentWorkflow", {
          workflowId,
          taskQueue: TASK_QUEUES.DELIVERY_WORKFLOWS,
          args: [{ deploymentId: "deployment-7" }],
        }),
      ),
    );
    expect(calls).toEqual([
      "lease",
      "step-sync",
      "lease",
      "test-e2e",
      "waited",
      "lease",
      "test-e2e",
      ...settled,
    ]);
    await replayDelivery(environment, workflowId);
  }, 60_000);

  it("a failed step finishes the deployment failed and settles nothing", async () => {
    const environment = getEnvironment();
    const calls: string[] = [];
    const { workflows, activities } = await createDeliveryWorkers(
      environment,
      modelActivities(calls, "step-sync"),
    );
    await expect(
      workflows.runUntil(
        activities.runUntil(
          environment.client.workflow.execute("deliveryDeploymentWorkflow", {
            workflowId: `model-failure-${crypto.randomUUID()}`,
            taskQueue: TASK_QUEUES.DELIVERY_WORKFLOWS,
            args: [{ deploymentId: "deployment-7" }],
          }),
        ),
      ),
    ).rejects.toThrow("Workflow execution failed");
    expect(calls).toEqual(["lease", "step-sync", "finish:failed"]);
  }, 60_000);

  it("every housekeeping tick observes monitors and drift and removes targets", async () => {
    const environment = getEnvironment();
    const observed: string[] = [];
    const tick = {
      ...quietDispatchActivities(),
      observeDeliveryMonitors: () => {
        observed.push("monitors");
        return { observed: 1 };
      },
      observeDeliveryDrift: () => {
        observed.push("drift");
        return { recorded: 0 };
      },
      removeDeliveryTargets: () => {
        observed.push("removals");
        return { removed: 0 };
      },
    };
    const { workflows, activities } = await createDeliveryWorkers(
      environment,
      tick,
    );
    const workflowId = `housekeeping-monitor-${crypto.randomUUID()}`;
    await workflows.runUntil(
      activities.runUntil(
        environment.client.workflow.execute("deliveryHousekeepingWorkflow", {
          workflowId,
          taskQueue: TASK_QUEUES.DELIVERY_WORKFLOWS,
        }),
      ),
    );
    expect(observed.toSorted()).toEqual(["drift", "monitors", "removals"]);
    await replayDelivery(environment, workflowId);
  }, 60_000);

  it("runs Tofu steps on the platform queue and waits there for the plan approval", async () => {
    const environment = getEnvironment();
    const calls: string[] = [];
    await runTofuRecipe(environment, calls, (key) => {
      const waiting = key === "step-approve" && !calls.includes("approved");
      if (waiting) calls.push("approved");
      return { waiting };
    });
    expect(calls).toEqual([
      "lease",
      "platform:step-plan",
      "lease",
      "platform:step-approve",
      "approved",
      "lease",
      "platform:step-approve",
      "lease",
      "platform:step-apply",
      "accept",
      "finish:succeeded",
      "settle",
    ]);
  }, 60_000);

  it("a rejected plan finishes the deployment failed and never applies it", async () => {
    const environment = getEnvironment();
    const calls: string[] = [];
    await expect(
      runTofuRecipe(environment, calls, (key) => {
        if (key === "step-approve")
          throw ApplicationFailure.nonRetryable(
            "Saved plan was rejected; nothing was applied",
            "DeliveryPlanRejected",
          );
        return { waiting: false };
      }),
    ).rejects.toThrow("Workflow execution failed");
    expect(calls).toEqual([
      "lease",
      "platform:step-plan",
      "lease",
      "platform:step-approve",
      "finish:failed",
    ]);
  }, 60_000);
});

describe("Delivery self-hosted handoff (D8)", () => {
  it("a self-hosted deployment hands off after applying and neither accepts nor settles (D8)", async () => {
    const environment = getEnvironment();
    const calls: string[] = [];
    const { workflows, activities } = await createDeliveryWorkers(environment, {
      ...modelActivities(calls),
      planDeliveryModel: () => ({
        keys: ["step-apply-safety", "step-sync"],
        resumeAt: 0,
        platform: [],
        handoff: true,
      }),
      handOffDelivery: () => {
        calls.push("handoff");
      },
    });
    const workflowId = `model-handoff-${crypto.randomUUID()}`;
    await workflows.runUntil(
      activities.runUntil(
        environment.client.workflow.execute("deliveryDeploymentWorkflow", {
          workflowId,
          taskQueue: TASK_QUEUES.DELIVERY_WORKFLOWS,
          args: [{ deploymentId: "deployment-7" }],
        }),
      ),
    );
    expect(calls).toEqual([
      "lease",
      "step-apply-safety",
      "lease",
      "step-sync",
      "handoff",
    ]);
    await replayDelivery(environment, workflowId);
  }, 60_000);

  it("the successor claims the handoff before verifying acceptance, then finishes and settles", async () => {
    const environment = getEnvironment();
    const calls: string[] = [];
    const { workflows, activities } = await createDeliveryWorkers(environment, {
      ...successorActivities(calls),
    });
    const workflowId = `handoff-${crypto.randomUUID()}`;
    await workflows.runUntil(
      activities.runUntil(
        environment.client.workflow.execute("deliveryHandoffWorkflow", {
          workflowId,
          taskQueue: TASK_QUEUES.DELIVERY_WORKFLOWS,
          args: [{ deploymentId: "deployment-7" }],
        }),
      ),
    );
    expect(calls).toEqual(["claim", ...settled]);
    await replayDelivery(environment, workflowId);
  }, 60_000);

  it("a refused claim touches nothing; an unverified successor leaves the deployment recovery-required", async () => {
    const environment = getEnvironment();
    const calls: string[] = [];
    const refused = await createDeliveryWorkers(environment, {
      ...successorActivities(calls),
      claimDeliveryHandoff: () => {
        calls.push("claim");
        throw ApplicationFailure.nonRetryable(
          "Deployment is owned by another executor identity; it is never re-owned",
          "DeliveryApi:CONFLICT",
        );
      },
    });
    const execute = (workflowId: string) =>
      environment.client.workflow.execute("deliveryHandoffWorkflow", {
        workflowId,
        taskQueue: TASK_QUEUES.DELIVERY_WORKFLOWS,
        args: [{ deploymentId: "deployment-7" }],
      });
    await expect(
      refused.workflows.runUntil(
        refused.activities.runUntil(execute(`refused-${crypto.randomUUID()}`)),
      ),
    ).rejects.toThrow("Workflow execution failed");
    expect(calls).toEqual(["claim"]);
    calls.length = 0;
    const unverified = await createDeliveryWorkers(environment, {
      ...successorActivities(calls),
      acceptDeliveryModel: () => {
        calls.push("accept");
        throw ApplicationFailure.nonRetryable("oracle probe failed");
      },
    });
    await expect(
      unverified.workflows.runUntil(
        unverified.activities.runUntil(
          execute(`unverified-${crypto.randomUUID()}`),
        ),
      ),
    ).rejects.toThrow("Workflow execution failed");
    expect(calls).toEqual(["claim", "accept", "fail-handoff"]);
  }, 60_000);
});

describe("A self-hosted step interrupted by its own executor's replacement (D8)", () => {
  it("a sync interrupted by its own executor's replacement runs again on the successor worker without Activity failure, then hands off (D8)", async () => {
    const environment = getEnvironment();
    const calls: string[] = [];
    const { workflows, activities } = await createDeliveryWorkers(
      environment,
      selfHostedActivities(calls, interruptedSync(calls, 1)),
    );
    const workflowId = `model-replaced-${crypto.randomUUID()}`;
    await workflows.runUntil(
      activities.runUntil(executeDeployment(environment, workflowId)),
    );
    expect(calls).toEqual([
      "lease",
      "step-apply-safety",
      "lease",
      "step-sync",
      "replaced",
      "lease",
      "step-sync",
      "handoff",
    ]);
    const history = await environment.client.workflow
      .getHandle(workflowId)
      .fetchHistory();
    expect(
      history.events?.some(
        (event) => event.activityTaskFailedEventAttributes != null,
      ),
    ).toBe(false);
    await replayDelivery(environment, workflowId);
  }, 60_000);

  it("resumes and replays histories that recorded the legacy DeliveryExecutorReplaced ActivityFailure", async () => {
    const environment = getEnvironment();
    const calls: string[] = [];
    const { workflows, activities } = await createDeliveryWorkers(
      environment,
      selfHostedActivities(calls, legacyThrownInterruptedSync(calls, 1)),
    );
    const workflowId = `model-legacy-replaced-${crypto.randomUUID()}`;
    await workflows.runUntil(
      activities.runUntil(executeDeployment(environment, workflowId)),
    );
    expect(calls).toEqual([
      "lease",
      "step-apply-safety",
      "lease",
      "step-sync",
      "replaced",
      "lease",
      "step-sync",
      "handoff",
    ]);
    await replayDelivery(environment, workflowId);
  }, 60_000);

  it("a genuinely failed self-hosted sync, an ordinary deployment's replacement, and a crash loop still finish failed", async () => {
    const environment = getEnvironment();
    const calls: string[] = [];
    const run = async (
      definitions: NonNullable<Parameters<typeof createDeliveryWorkers>[1]>,
    ) => {
      calls.length = 0;
      const { workflows, activities } = await createDeliveryWorkers(
        environment,
        definitions,
      );
      await expect(
        workflows.runUntil(
          activities.runUntil(
            executeDeployment(environment, `model-${crypto.randomUUID()}`),
          ),
        ),
      ).rejects.toThrow("Workflow execution failed");
    };
    // A Failed owned operation is the step's verdict, never a replacement.
    await run(
      selfHostedActivities(calls, () => {
        throw ApplicationFailure.nonRetryable(
          "Owned sync of delivery ended Failed: one or more objects failed",
        );
      }),
    );
    expect(calls).toEqual([
      "lease",
      "step-apply-safety",
      "lease",
      "step-sync",
      "finish:failed",
    ]);
    // Only a self-hosted deployment's plan resumes after a replacement.
    await run({
      ...selfHostedActivities(calls, interruptedSync(calls, 1)),
      planDeliveryModel: () => ({
        keys: ["step-apply-safety", "step-sync"],
        resumeAt: 0,
        platform: [],
        handoff: false,
      }),
    });
    expect(calls).toEqual([
      "lease",
      "step-apply-safety",
      "lease",
      "step-sync",
      "replaced",
      "finish:failed",
    ]);
    // A step replaced on every attempt is a crash loop, not a handoff.
    await run(selfHostedActivities(calls, interruptedSync(calls, 10)));
    expect(calls).toEqual([
      "lease",
      "step-apply-safety",
      "lease",
      ...Array.from({ length: 3 }, () => [
        "step-sync",
        "replaced",
        "lease",
      ]).flat(),
      "step-sync",
      "replaced",
      "finish:failed",
    ]);
  }, 60_000);
});

/** A plan whose sync may retry; its attempts throw what `fail` returns. */
function retryableActivities(
  calls: string[],
  fail: (attempt: number) => Error | undefined,
) {
  let attempts = 0;
  return {
    ...modelActivities(calls),
    planDeliveryModel: () => ({
      keys: ["step-sync"],
      resumeAt: 0,
      platform: [],
      retryable: ["step-sync"],
    }),
    runDeliveryModelStep: (_id: string, key: string) => {
      calls.push(key);
      const failure = fail(++attempts);
      if (failure !== undefined) throw failure;
      return { waiting: false };
    },
  };
}

async function runDeployment(
  definitions: NonNullable<Parameters<typeof createDeliveryWorkers>[1]>,
) {
  const environment = getEnvironment();
  const { workflows, activities } = await createDeliveryWorkers(
    environment,
    definitions,
  );
  const workflowId = `model-retry-${crypto.randomUUID()}`;
  const result = workflows.runUntil(
    activities.runUntil(executeDeployment(environment, workflowId)),
  );
  return { environment, workflowId, result };
}

const dropped = () => new Error("socket connection was closed");

describe("Delivery transient step retry", () => {
  it("runs a step again after a passing fault and replays", async () => {
    const calls: string[] = [];
    const { environment, workflowId, result } = await runDeployment(
      retryableActivities(calls, (attempt) =>
        attempt < 3 ? dropped() : undefined,
      ),
    );
    await result;
    expect(calls).toEqual([
      "lease",
      "step-sync",
      "lease",
      "step-sync",
      "lease",
      "step-sync",
      ...settled,
    ]);
    await replayDelivery(environment, workflowId);
  }, 60_000);

  it("gives up after three retries", async () => {
    const calls: string[] = [];
    const { result } = await runDeployment(retryableActivities(calls, dropped));
    await expect(result).rejects.toThrow("Workflow execution failed");
    expect(calls.filter((call) => call === "step-sync")).toHaveLength(4);
    expect(calls.at(-1)).toBe("finish:failed");
  }, 60_000);

  it("never retries a refusal or a failed Job", async () => {
    for (const failure of [
      ApplicationFailure.nonRetryable("refused", "DeliveryApplySafetyRefused"),
      ApplicationFailure.create({ type: "DeliveryJobFailedError" }),
    ]) {
      const calls: string[] = [];
      const { result } = await runDeployment(
        retryableActivities(calls, () => failure),
      );
      await expect(result).rejects.toThrow("Workflow execution failed");
      expect(calls).toEqual(["lease", "step-sync", "finish:failed"]);
    }
  }, 60_000);

  it("never retries a step the plan leaves out, such as a Tofu apply", async () => {
    const environment = getEnvironment();
    const calls: string[] = [];
    const platform = await Worker.create({
      connection: environment.nativeConnection,
      namespace: "default",
      taskQueue: TASK_QUEUES.DELIVERY_PLATFORM,
      activities: {
        runDeliveryModelPlatformStep: (_id: string, key: string) => {
          calls.push(`platform:${key}`);
          if (key === "step-apply") throw dropped();
          return { waiting: false };
        },
      },
    });
    const { result } = await runDeployment({
      ...modelActivities(calls),
      planDeliveryModel: () => ({
        keys: ["step-plan", "step-apply"],
        resumeAt: 0,
        platform: ["step-plan", "step-apply"],
        retryable: ["step-plan"],
      }),
    });
    await expect(platform.runUntil(result)).rejects.toThrow(
      "Workflow execution failed",
    );
    expect(calls).toEqual([
      "lease",
      "platform:step-plan",
      "lease",
      "platform:step-apply",
      "finish:failed",
    ]);
  }, 60_000);

  it("replays a failed step recorded before retries existed", async () => {
    const environment = getEnvironment();
    const before = await Worker.create({
      connection: environment.nativeConnection,
      namespace: "default",
      taskQueue: TASK_QUEUES.DELIVERY_WORKFLOWS,
      workflowBundle: await workflowBundleFor(
        new URL(
          "replay-fixtures/delivery-model-before-step-retry.ts",
          import.meta.url,
        ).pathname,
      ),
    });
    const calls: string[] = [];
    const activities = await Worker.create({
      connection: environment.nativeConnection,
      namespace: "default",
      taskQueue: TASK_QUEUES.DELIVERY,
      activities: retryableActivities(calls, dropped),
    });
    const workflowId = `model-before-retry-${crypto.randomUUID()}`;
    await expect(
      before.runUntil(
        activities.runUntil(executeDeployment(environment, workflowId)),
      ),
    ).rejects.toThrow("Workflow execution failed");
    expect(calls).toEqual(["lease", "step-sync", "finish:failed"]);
    await replayDelivery(environment, workflowId);
  }, 60_000);
});
