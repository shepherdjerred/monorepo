import { describe, expect, it } from "vitest";
import {
  codeReviewWorkerActivities,
  opsWorkerActivities,
  reportActivities,
} from "./activities/index.ts";
import { checkPrMergeConflictsActivities } from "./activities/maintenance/check-pr-merge-conflicts.ts";
import { TASK_QUEUES } from "./shared/task-queues.ts";
import {
  getWorkerRoleContract,
  QUEUE_WORKER_DEFINITIONS,
  type QueueWorkerRole,
} from "./worker-config.ts";

const ACTIVITY_TASK_QUEUES = Object.values(TASK_QUEUES).filter(
  (taskQueue) =>
    taskQueue !== TASK_QUEUES.WORKFLOWS &&
    taskQueue !== TASK_QUEUES.DELIVERY_WORKFLOWS &&
    taskQueue !== TASK_QUEUES.SCOUT_BETA &&
    taskQueue !== TASK_QUEUES.SCOUT_PROD &&
    taskQueue !== TASK_QUEUES.STORM_FORUM_BETA &&
    taskQueue !== TASK_QUEUES.STORM_FORUM_PROD,
);

function activityNamesFor(
  role: Exclude<QueueWorkerRole, "workflows" | "delivery-workflows">,
): string[] {
  const definition = QUEUE_WORKER_DEFINITIONS.find(
    (candidate) => candidate.role === role,
  );
  if (definition?.kind !== "activity") {
    throw new Error(`Missing Activity Worker definition for ${role}`);
  }
  return Object.keys(definition.activities);
}

describe("Temporal worker role contracts", () => {
  it("registers public Support replies on the dedicated GitHub queue only", () => {
    const owners = QUEUE_WORKER_DEFINITIONS.filter(
      (definition) =>
        definition.kind === "activity" &&
        Object.hasOwn(definition.activities, "deliverSupportGitHubReply"),
    );
    expect(owners).toMatchObject([
      {
        kind: "activity",
        role: "support-github",
        taskQueue: TASK_QUEUES.SUPPORT_GITHUB,
        maxConcurrentActivityTaskExecutions: 1,
      },
    ]);
  });
  it("isolates Delivery orchestration from central pollers and all effect capabilities", () => {
    expect(getWorkerRoleContract("delivery-workflows")).toMatchObject({
      workers: [
        {
          kind: "workflow",
          role: "delivery-workflows",
          taskQueue: TASK_QUEUES.DELIVERY_WORKFLOWS,
        },
      ],
      runsGateway: false,
      runsEventBridge: false,
      restoresDiscordArchiveMetrics: false,
    });
    expect(
      getWorkerRoleContract("workflows").workers.map(
        (worker) => worker.taskQueue,
      ),
    ).toEqual([TASK_QUEUES.WORKFLOWS]);
  });
  it("keeps all provider-bearing platform effects out of the ordinary Delivery capability", () => {
    expect(activityNamesFor("delivery-platform").sort()).toEqual([
      "executeDeliveryControlPlane",
      "executeDeliveryPlatform",
      "inspectDeliveryPlatformRecovery",
      "reapSettledDeliveryPlatformJobs",
      "runDeliveryModelPlatformStep",
    ]);
    for (const platformOnly of [
      "executeDeliveryPlatform",
      "reapSettledDeliveryPlatformJobs",
      "runDeliveryModelPlatformStep",
    ])
      expect(activityNamesFor("delivery")).not.toContain(platformOnly);
  });
  it.each(["matchProviderFeedSource"])(
    "registers %s only on the existing network worker",
    (activity) => {
      const owners = QUEUE_WORKER_DEFINITIONS.filter(
        (definition) =>
          definition.kind === "activity" &&
          Object.hasOwn(definition.activities, activity),
      );
      expect(owners.map((definition) => definition.role)).toEqual([
        "media-network",
      ]);
      expect(activityNamesFor("media-files")).not.toContain(activity);
    },
  );
  it("leaves forum activities with the workers that mount each forum's files", () => {
    for (const taskQueue of [
      TASK_QUEUES.STORM_FORUM_BETA,
      TASK_QUEUES.STORM_FORUM_PROD,
    ]) {
      expect(
        QUEUE_WORKER_DEFINITIONS.some(
          (definition) => definition.taskQueue === taskQueue,
        ),
      ).toBe(false);
    }
  });
  it("assigns every Activity queue to exactly one capability role", () => {
    const ownershipCounts = new Map<string, number>();
    for (const definition of QUEUE_WORKER_DEFINITIONS.filter(
      (candidate) => candidate.kind === "activity",
    )) {
      ownershipCounts.set(
        definition.taskQueue,
        (ownershipCounts.get(definition.taskQueue) ?? 0) + 1,
      );
    }

    expect(
      [...ownershipCounts.entries()].sort(([left], [right]) =>
        left.localeCompare(right),
      ),
    ).toEqual(
      ACTIVITY_TASK_QUEUES.sort((left, right) => left.localeCompare(right)).map(
        (taskQueue) => [taskQueue, 1],
      ),
    );
  });

  it("polls only the canonical Workflow queue", () => {
    const workflowDefinitions = getWorkerRoleContract("workflows").workers;
    expect(
      workflowDefinitions.every((definition) => definition.kind === "workflow"),
    ).toBe(true);
    expect(
      workflowDefinitions.map((definition) => definition.taskQueue),
    ).toEqual([TASK_QUEUES.WORKFLOWS]);
  });

  it("preserves the Glitter alias", () => {
    expect(
      getWorkerRoleContract("glitter").workers.map(
        (definition) => definition.taskQueue,
      ),
    ).toEqual([TASK_QUEUES.DISCORD_ARCHIVE, TASK_QUEUES.GLITTER_CONTEXT]);
  });

  it("polls only the finance activity queue on the finance role", () => {
    expect(
      getWorkerRoleContract("finance").workers.map(
        (definition) => definition.taskQueue,
      ),
    ).toEqual([TASK_QUEUES.FINANCE]);
  });

  it("keeps embedded Scout Workflow queues out of central workers", () => {
    expect(
      getWorkerRoleContract("scout").workers.map(
        (definition) => definition.taskQueue,
      ),
    ).toEqual([TASK_QUEUES.SCOUT]);
    expect(
      QUEUE_WORKER_DEFINITIONS.some(
        (definition) =>
          definition.taskQueue === TASK_QUEUES.SCOUT_BETA ||
          definition.taskQueue === TASK_QUEUES.SCOUT_PROD,
      ),
    ).toBe(false);
  });

  it("keeps gateway and event-bridge ownership explicit", () => {
    expect(getWorkerRoleContract("control")).toMatchObject({
      runsGateway: true,
      validatesScheduleEnvironmentLocally: false,
      runsEventBridge: false,
      workers: [],
    });
    expect(getWorkerRoleContract("home")).toMatchObject({
      runsGateway: false,
      runsEventBridge: true,
    });
  });

  it("runs every canonical queue and control surface locally", () => {
    const contract = getWorkerRoleContract("all");
    expect(contract.workers).toHaveLength(ACTIVITY_TASK_QUEUES.length + 2);
    expect(contract.runsGateway).toBe(true);
    expect(contract.validatesScheduleEnvironmentLocally).toBe(true);
    expect(contract.runsEventBridge).toBe(true);
    expect(contract.restoresDiscordArchiveMetrics).toBe(true);
  });

  it("applies the planned activity concurrency by domain", () => {
    const concurrency = new Map(
      QUEUE_WORKER_DEFINITIONS.filter(
        (definition) => definition.kind === "activity",
      ).map((definition) => [
        definition.taskQueue,
        definition.maxConcurrentActivityTaskExecutions,
      ]),
    );
    expect(concurrency.get(TASK_QUEUES.HOME)).toBe(4);
    expect(concurrency.get(TASK_QUEUES.REPORTS)).toBe(4);
    expect(concurrency.get(TASK_QUEUES.MEDIA_NETWORK)).toBe(8);
    expect(concurrency.get(TASK_QUEUES.MEDIA_FILES)).toBe(4);
    expect(concurrency.get(TASK_QUEUES.CODE_REVIEW)).toBe(8);
    expect(concurrency.get(TASK_QUEUES.OPS)).toBe(16);
    const serialQueues = [
      TASK_QUEUES.BILLING,
      TASK_QUEUES.ETCD_BACKUP,
      TASK_QUEUES.GLITTER_CONTEXT,
      TASK_QUEUES.DISCORD_ARCHIVE,
      TASK_QUEUES.INFRA,
      TASK_QUEUES.MINING_RESET,
      TASK_QUEUES.MAINTENANCE,
      TASK_QUEUES.REPO_AUTOMATION,
      TASK_QUEUES.MERGE,
      TASK_QUEUES.SCOUT,
    ];
    for (const serialQueue of serialQueues) {
      expect(concurrency.get(serialQueue)).toBe(1);
    }
  });
});

describe("Merge activity isolation", () => {
  it("does not share claims or acknowledgements with agents and review workers", () => {
    const merge = getWorkerRoleContract("merge");
    expect(merge.workers).toMatchObject([
      { taskQueue: TASK_QUEUES.MERGE, maxConcurrentActivityTaskExecutions: 1 },
    ]);
    expect(activityNamesFor("merge")).toEqual([
      "claimAndRunMerge",
      "recordMergeResult",
      "claimAndRunMergeTrain",
      "recordMergeTrainResult",
      "reapOrphanMergeTrainRefs",
    ]);
    for (const worker of QUEUE_WORKER_DEFINITIONS) {
      if (worker.kind === "activity" && worker.role !== "merge") {
        expect(worker.activities).not.toHaveProperty("claimAndRunMerge");
        expect(worker.activities).not.toHaveProperty("recordMergeResult");
        expect(worker.activities).not.toHaveProperty("claimAndRunMergeTrain");
        expect(worker.activities).not.toHaveProperty("recordMergeTrainResult");
        expect(worker.activities).not.toHaveProperty(
          "reapOrphanMergeTrainRefs",
        );
      }
    }
  });
});

describe("Renovate proposal activity isolation", () => {
  it("registers the Renovate proposal Activity exclusively on its isolated worker", () => {
    const role = "renovate-proposal";
    expect(getWorkerRoleContract(role)).toMatchObject({
      workers: [
        {
          kind: "activity",
          role,
          taskQueue: TASK_QUEUES.RENOVATE_PROPOSAL,
          maxConcurrentActivityTaskExecutions: 1,
        },
      ],
      runsGateway: false,
      runsEventBridge: false,
      restoresDiscordArchiveMetrics: false,
    });
    expect(activityNamesFor(role)).toEqual(["proposeRenovateBundle"]);
    const owners = QUEUE_WORKER_DEFINITIONS.filter(
      (definition) =>
        definition.kind === "activity" &&
        Object.hasOwn(definition.activities, "proposeRenovateBundle"),
    );
    expect(owners.map((definition) => definition.role)).toEqual([role]);
    expect(queueActivities("repo", TASK_QUEUES.REPO_AUTOMATION)).toContain(
      "loadRenovateProposalCanary",
    );
  });
});

describe("Ops activity isolation", () => {
  it("isolates lightweight Ops reads without multiplying heavy infra jobs", () => {
    const workers = getWorkerRoleContract("infra").workers;
    const ops = workers.find((worker) => worker.taskQueue === TASK_QUEUES.OPS);
    const infra = workers.find(
      (worker) => worker.taskQueue === TASK_QUEUES.INFRA,
    );
    const mining = workers.find(
      (worker) => worker.taskQueue === TASK_QUEUES.MINING_RESET,
    );
    expect(ops).toMatchObject({
      kind: "activity",
      activities: opsWorkerActivities,
      maxConcurrentActivityTaskExecutions: 16,
    });
    expect(infra).toMatchObject({ maxConcurrentActivityTaskExecutions: 1 });
    expect(mining).toMatchObject({ maxConcurrentActivityTaskExecutions: 1 });
    expect(Object.keys(opsWorkerActivities)).not.toContain(
      "refreshHomelabCrdImports",
    );
    expect(activityNamesFor("infra")).not.toContain("collectOpsKubernetes");
    expect(activityNamesFor("infra")).not.toContain("runCiBudgetAudit");
    expect(queueActivities("infra", TASK_QUEUES.OPS)).toContain(
      "runCiBudgetAudit",
    );
    expect(activityNamesFor("infra")).toContain("syncAnalyticsPinterest");
    expect(activityNamesFor("infra")).toContain("runAnalyticsMaintenance");
    expect(activityNamesFor("infra")).toContain("syncStormDiscordInvites");
    expect(activityNamesFor("infra")).toContain("auditAppleAsc");
    expect(queueActivities("infra", TASK_QUEUES.INFRA)).toContain(
      "drawStormMapPictures",
    );
    expect(queueActivities("infra", TASK_QUEUES.INFRA)).toContain(
      "assessMainVulnScan",
    );
  });
});

function queueActivities(
  role: Exclude<QueueWorkerRole, "workflows" | "delivery-workflows">,
  taskQueue: string,
): string[] {
  const worker = getWorkerRoleContract(role).workers.find(
    (candidate) => candidate.taskQueue === taskQueue,
  );
  if (worker?.kind !== "activity")
    throw new Error(`${role} does not poll ${taskQueue} for Activities`);
  return Object.keys(worker.activities);
}

describe("CI maintenance activity routing", () => {
  it("registers each Activity the coordinator and its tick call on the queue they call it on", () => {
    expect(queueActivities("repo", TASK_QUEUES.REPO_AUTOMATION)).toEqual(
      expect.arrayContaining([
        "wakeCiMaintenance",
        "inspectCiMaintenance",
        "submitCiMaintenance",
        "cancelStuckCiMaintenance",
      ]),
    );
    expect(queueActivities("infra", TASK_QUEUES.OPS)).toContain(
      "publishCiMaintenanceHealth",
    );
    expect(queueActivities("infra", TASK_QUEUES.INFRA)).toContain(
      "publishCiWorkspaceGoldenSnapshot",
    );
    expect(queueActivities("infra", TASK_QUEUES.MINING_RESET)).toEqual(
      expect.arrayContaining([
        "reconcileStormFountain",
        "reconcileStormSeasonalWorld",
      ]),
    );
  });
});

describe("Temporal capability boundaries", () => {
  it("gives PR conflict checks one independent slot and keeps scheduled checks runnable", () => {
    const workers = getWorkerRoleContract("repo").workers;
    const oldQueue = workers.find(
      (worker) => worker.taskQueue === TASK_QUEUES.REPO_AUTOMATION,
    );
    const conflicts = workers.find(
      (worker) => worker.taskQueue === TASK_QUEUES.PR_CONFLICTS,
    );
    expect(oldQueue).toMatchObject({
      activities: checkPrMergeConflictsActivities,
      maxConcurrentActivityTaskExecutions: 1,
    });
    expect(conflicts).toMatchObject({
      activities: checkPrMergeConflictsActivities,
      maxConcurrentActivityTaskExecutions: 1,
    });
    expect(queueActivities("repo", TASK_QUEUES.PR_CONFLICTS)).toEqual([
      "runCheckPrMergeConflicts",
    ]);
  });

  it("registers code-review concurrency alongside repo automation without retired chat queues", () => {
    const repoWorkers = getWorkerRoleContract("repo").workers;
    expect(repoWorkers.map((worker) => worker.taskQueue)).toEqual([
      TASK_QUEUES.REPO_AUTOMATION,
      TASK_QUEUES.PR_CONFLICTS,
      TASK_QUEUES.CODE_REVIEW,
    ]);
    const codeReviewWorker = repoWorkers.find(
      (worker) => worker.taskQueue === TASK_QUEUES.CODE_REVIEW,
    );
    expect(codeReviewWorker).toMatchObject({
      kind: "activity",
      role: "repo",
      activities: codeReviewWorkerActivities,
      maxConcurrentActivityTaskExecutions: 8,
    });
  });

  it("does not register retired personal-agent queues or activities", () => {
    for (const retiredQueue of [
      "agent-task",
      "agent-chat-dispatch",
      "agent-chat-receipts",
      "agent-chat-ingress",
      "agent-chat-delivery",
      "agent-chat-photon",
      "agent-chat-imessage",
    ]) {
      expect(Object.values(TASK_QUEUES)).not.toContain(retiredQueue);
    }
    expect(reportActivities).not.toHaveProperty("sendAgentTaskEmail");
    expect(reportActivities).not.toHaveProperty("sendAgentTaskFailureReport");
    expect(reportActivities).not.toHaveProperty("runAgentTask");
  });
});
