import { describe, expect, test } from "vitest";
import {
  buildExecutionMetadata,
  executionDomainForTaskQueue,
  executionDomainForTaskQueues,
  executionDomainForWorkflow,
  parseTemporalBootstrapMetadata,
} from "./execution-metadata.ts";
import { TASK_QUEUES } from "./task-queues.ts";

const RELEASE_COMMIT = "0123456789abcdef0123456789abcdef01234567";

describe("central Temporal execution metadata", () => {
  test("maps every task queue to an execution domain", () => {
    expect(executionDomainForTaskQueue(TASK_QUEUES.HOME)).toBe("home");
    expect(executionDomainForTaskQueue(TASK_QUEUES.REPORTS)).toBe("reports");
    expect(executionDomainForTaskQueue(TASK_QUEUES.INFRA)).toBe("infra");
    expect(executionDomainForTaskQueue(TASK_QUEUES.REPO_AUTOMATION)).toBe(
      "repo",
    );
    expect(executionDomainForTaskQueue(TASK_QUEUES.SCOUT)).toBe("scout");
    expect(executionDomainForTaskQueue(TASK_QUEUES.AGENT_TASK)).toBe("agent");
    expect(executionDomainForTaskQueue(TASK_QUEUES.AGENT_CHAT_DISPATCH)).toBe(
      "agent",
    );
    expect(executionDomainForTaskQueue(TASK_QUEUES.AGENT_CHAT_RECEIPTS)).toBe(
      "agent",
    );
    expect(executionDomainForTaskQueue(TASK_QUEUES.AGENT_CHAT_IMESSAGE)).toBe(
      "platform",
    );
    expect(executionDomainForTaskQueue(TASK_QUEUES.AGENT_CHAT_INGRESS)).toBe(
      "platform",
    );
    expect(executionDomainForTaskQueue(TASK_QUEUES.AGENT_CHAT_DELIVERY)).toBe(
      "platform",
    );
    expect(executionDomainForTaskQueue(TASK_QUEUES.GLITTER_CORPUS)).toBe(
      "glitter",
    );
    expect(executionDomainForTaskQueue(TASK_QUEUES.MAINTENANCE)).toBe(
      "maintenance",
    );
    expect(executionDomainForTaskQueue(TASK_QUEUES.WORKFLOWS)).toBe("platform");
  });

  test("keeps a multi-queue infra worker in the infra telemetry domain", () => {
    expect(
      executionDomainForTaskQueues([
        TASK_QUEUES.INFRA,
        TASK_QUEUES.MINING_RESET,
      ]),
    ).toBe("infra");
    expect(
      executionDomainForTaskQueues([TASK_QUEUES.INFRA, TASK_QUEUES.HOME]),
    ).toBe("platform");
  });

  describe("executionDomainForWorkflow", () => {
    test.each([
      "runStormPromotion",
      "manageStormPromotion",
      "dispatchStormPromotion",
      "reportStormPromotion",
      "reportStormPromotionAcceptance",
    ])("keeps %s visible in the agent domain", (workflowType) => {
      expect(
        executionDomainForWorkflow(workflowType, TASK_QUEUES.WORKFLOWS),
      ).toBe("agent");
    });
    test("resolves a known workflowType regardless of the shared WORKFLOWS queue", () => {
      // Every new central execution targets TASK_QUEUES.WORKFLOWS, so
      // taskQueue alone can no longer distinguish home/reports/repo/etc. —
      // the workflowType lookup is what actually differentiates them.
      expect(
        executionDomainForWorkflow("goodMorningWakeUp", TASK_QUEUES.WORKFLOWS),
      ).toBe("home");
      expect(
        executionDomainForWorkflow("reconcileRoborock", TASK_QUEUES.WORKFLOWS),
      ).toBe("home");
      expect(
        executionDomainForWorkflow(
          "runHomelabAuditWorkflow",
          TASK_QUEUES.WORKFLOWS,
        ),
      ).toBe("infra");
      expect(
        executionDomainForWorkflow("agentTaskWorkflow", TASK_QUEUES.WORKFLOWS),
      ).toBe("agent");
      expect(
        executionDomainForWorkflow(
          "httpAgentChatWorkflow",
          TASK_QUEUES.WORKFLOWS,
        ),
      ).toBe("agent");
      expect(
        executionDomainForWorkflow(
          "runRenovateProposalCanary",
          TASK_QUEUES.WORKFLOWS,
        ),
      ).toBe("repo");
    });

    test("falls back to the taskQueue mapping for an unlisted workflowType", () => {
      expect(
        executionDomainForWorkflow("someFutureWorkflow", TASK_QUEUES.HOME),
      ).toBe("home");
      expect(
        executionDomainForWorkflow("someFutureWorkflow", TASK_QUEUES.WORKFLOWS),
      ).toBe("platform");
    });
  });

  test("uses a Scout stage as the execution environment", () => {
    const bootstrap = parseTemporalBootstrapMetadata("prod", RELEASE_COMMIT);
    expect(
      buildExecutionMetadata({
        bootstrap,
        workflowType: "runScoutDataDragonVersionCheck",
        taskQueue: TASK_QUEUES.SCOUT_BETA,
        trigger: "schedule",
      }).Environment,
    ).toBe("beta");
  });

  test("normalizes the central production bootstrap name", () => {
    expect(
      parseTemporalBootstrapMetadata("production", RELEASE_COMMIT).environment,
    ).toBe("prod");
  });

  test("fails fast on missing bootstrap metadata", () => {
    expect(() =>
      parseTemporalBootstrapMetadata(undefined, undefined),
    ).toThrow();
  });
});
