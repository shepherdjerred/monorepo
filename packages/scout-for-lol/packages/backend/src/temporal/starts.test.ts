import { describe, expect, test } from "vitest";
import {
  WorkflowExecutionAlreadyStartedError,
  WorkflowIdConflictPolicy,
  WorkflowIdReusePolicy,
  type WorkflowStartOptions,
} from "@temporalio/client";
import {
  startOrReuseWorkflow,
  startScoutChampionMasteryRefresh,
  startScoutGatewayReadyIngestionReconciliation,
  type ScoutWorkflowStarter,
} from "#src/temporal/starts.ts";

type RecordedStart = {
  readonly workflowType: string;
  readonly options: WorkflowStartOptions;
};

/**
 * The starter's parameter type is structural precisely so this can be a plain
 * object: the real Temporal Client satisfies it, and a test needs no `as`
 * cast and no mock framework to build one.
 */
function fakeStarter(failWith?: () => Error) {
  const starts: RecordedStart[] = [];
  const client: ScoutWorkflowStarter = {
    workflow: {
      start: (workflowType, options) => {
        starts.push({ workflowType, options });
        return failWith === undefined
          ? Promise.resolve(undefined)
          : Promise.reject(failWith());
      },
    },
  };
  return { client, starts };
}

describe("startScoutGatewayReadyIngestionReconciliation", () => {
  test("starts the reconciliation workflow with the gateway-ready trigger", async () => {
    const { client, starts } = fakeStarter();

    await startScoutGatewayReadyIngestionReconciliation(client, "beta");

    expect(starts).toHaveLength(1);
    const [start] = starts;
    expect(start?.workflowType).toBe("scoutIngestionReconciliationWorkflow");
    expect(start?.options.workflowId).toBe(
      "scout-beta-ingestion-reconciliation-gateway-ready",
    );
    expect(start?.options.taskQueue).toBe("scout-beta");
    expect(start?.options.args).toEqual([
      { stage: "beta", trigger: "gateway-ready" },
    ]);
  });

  test("lets a repeat boot start a new run after a completed one", async () => {
    const { client, starts } = fakeStarter();

    await startScoutGatewayReadyIngestionReconciliation(client, "prod");

    const [start] = starts;
    expect(start?.options.workflowIdReusePolicy).toBe(
      WorkflowIdReusePolicy.ALLOW_DUPLICATE,
    );
    expect(start?.options.workflowIdConflictPolicy).toBe(
      WorkflowIdConflictPolicy.USE_EXISTING,
    );
  });

  test("treats an already-running reconciliation as success", async () => {
    const { client } = fakeStarter(
      () =>
        new WorkflowExecutionAlreadyStartedError(
          "Workflow execution already started",
          "scout-beta-ingestion-reconciliation-gateway-ready",
          "scoutIngestionReconciliationWorkflow",
        ),
    );

    await expect(
      startScoutGatewayReadyIngestionReconciliation(client, "beta"),
    ).resolves.toBeUndefined();
  });

  test("propagates other start failures so the caller can warn", async () => {
    const { client } = fakeStarter(() => new Error("temporal unavailable"));

    await expect(
      startScoutGatewayReadyIngestionReconciliation(client, "beta"),
    ).rejects.toThrow("temporal unavailable");
  });
});

describe("startOrReuseWorkflow", () => {
  test("returns the handle for a closed execution in the same acquisition bucket", async () => {
    const existing = { execution: "completed" };

    await expect(
      startOrReuseWorkflow(
        () =>
          Promise.reject(
            new WorkflowExecutionAlreadyStartedError(
              "Workflow execution already started",
              "scout-beta-explore-history-puuid-bucket",
              "scoutExploreHistoryWorkflow",
            ),
          ),
        () => existing,
      ),
    ).resolves.toBe(existing);
  });

  test("propagates a start failure that is not an existing execution", async () => {
    await expect(
      startOrReuseWorkflow(
        () => Promise.reject(new Error("temporal unavailable")),
        () => ({ execution: "never reached" }),
      ),
    ).rejects.toThrow("temporal unavailable");
  });
});

describe("startScoutChampionMasteryRefresh", () => {
  test("starts a deterministic workflow with ALLOW_DUPLICATE_FAILED_ONLY", async () => {
    const { client, starts } = fakeStarter();
    const fetchedAt = new Date("2026-08-01T00:00:00.000Z");

    await startScoutChampionMasteryRefresh(
      client,
      { stage: "beta", puuid: "puuid_123", region: "AMERICA_NORTH" },
      fetchedAt,
    );

    expect(starts).toHaveLength(1);
    const [start] = starts;
    expect(start?.workflowType).toBe("scoutChampionMasteryRefreshWorkflow");
    expect(start?.options.workflowId).toBe(
      `scout-beta-champion-mastery:puuid_123:${fetchedAt.getTime().toString()}`,
    );
    expect(start?.options.taskQueue).toBe("scout-beta");
    expect(start?.options.workflowIdReusePolicy).toBe(
      WorkflowIdReusePolicy.ALLOW_DUPLICATE_FAILED_ONLY,
    );
    expect(start?.options.workflowIdConflictPolicy).toBe(
      WorkflowIdConflictPolicy.USE_EXISTING,
    );
    expect(start?.options.args).toEqual([
      { stage: "beta", puuid: "puuid_123", region: "AMERICA_NORTH" },
    ]);
  });

  test("uses missing in the workflow ID when no snapshot exists yet", async () => {
    const { client, starts } = fakeStarter();

    await startScoutChampionMasteryRefresh(
      client,
      { stage: "prod", puuid: "puuid_123", region: "EU_WEST" },
      undefined,
    );

    expect(starts[0]?.options.workflowId).toBe(
      "scout-prod-champion-mastery:puuid_123:missing",
    );
  });

  test("treats an already-completed refresh for the same snapshot as a no-op", async () => {
    const { client } = fakeStarter(
      () =>
        new WorkflowExecutionAlreadyStartedError(
          "Workflow execution already started",
          "scout-beta-champion-mastery:puuid_123:missing",
          "scoutChampionMasteryRefreshWorkflow",
        ),
    );

    await expect(
      startScoutChampionMasteryRefresh(
        client,
        { stage: "beta", puuid: "puuid_123", region: "AMERICA_NORTH" },
        undefined,
      ),
    ).resolves.toBeUndefined();
  });
});
