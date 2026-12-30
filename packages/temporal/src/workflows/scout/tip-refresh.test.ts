import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { describe, expect, test, vi } from "vitest";
import {
  DataDragonTipVersion,
  SCOUT_TIP_MODEL,
  type ScoutTipRefreshResult,
} from "#shared/scout/tip-refresh-contract.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";
import { runScoutTipRefresh } from "./tip-refresh.ts";

describe("Scout tip refresh", () => {
  test("spends only after a published patch advances and attempts each patch once", async () => {
    const environment = await TestWorkflowEnvironment.createTimeSkipping();
    try {
      const workflowBundle = await workflowBundleFor(
        new URL("tip-refresh.ts", import.meta.url).pathname,
      );
      let version = DataDragonTipVersion.parse("16.9.1");
      const readVersion = vi.fn(() => version);
      const notesAvailable = vi.fn(() => true);
      const refresh = vi.fn((): ScoutTipRefreshResult => ({
        outcome: "skipped",
        reason: "no-diff",
        dataDragonVersion: version,
        changedFiles: 0,
        summary: {
          generated: 0,
          current: 2,
          dropped: 0,
          notStarted: 0,
          stoppedByBudget: false,
          spentUsd: 0,
          modelCalls: 0,
        },
      }));
      const worker = await Worker.create({
        connection: environment.nativeConnection,
        taskQueue: TASK_QUEUES.SCOUT,
        workflowBundle,
        activities: {
          readScoutTipsPublishedDataDragonVersion: readVersion,
          scoutTipPatchNotesAvailable: notesAvailable,
          refreshScoutTipsForPatch: refresh,
        },
      });
      const start = async (maxCostUsd: number) =>
        environment.client.workflow.start(runScoutTipRefresh, {
          workflowId: `scout-tip-refresh-test-${crypto.randomUUID()}`,
          taskQueue: TASK_QUEUES.SCOUT,
          args: [
            {
              model: SCOUT_TIP_MODEL,
              maxCostUsd,
              afterDataDragonVersion: "16.10.1",
            },
          ],
        });

      await worker.runUntil(async () => {
        const disabled = await start(0);
        await expect(disabled.result()).resolves.toEqual({
          outcome: "skipped",
          reason: "disabled",
        });
        expect(readVersion).not.toHaveBeenCalled();

        await expect(
          start(2).then((handle) => handle.result()),
        ).resolves.toMatchObject({
          reason: "version-current",
        });
        version = DataDragonTipVersion.parse("16.10.1");
        await expect(
          start(2).then((handle) => handle.result()),
        ).resolves.toMatchObject({
          reason: "version-current",
        });
        expect(refresh).not.toHaveBeenCalled();

        version = DataDragonTipVersion.parse("16.11.1");
        notesAvailable.mockImplementationOnce(() => false);
        await expect(
          start(2).then((handle) => handle.result()),
        ).resolves.toMatchObject({
          reason: "notes-pending",
        });
        expect(refresh).not.toHaveBeenCalled();
        const published = await start(2);
        await expect(published.result()).resolves.toMatchObject({
          reason: "no-diff",
          summary: { spentUsd: 0, modelCalls: 0 },
        });
        expect(refresh).toHaveBeenCalledExactlyOnceWith({
          dataDragonVersion: "16.11.1",
          afterDataDragonVersion: "16.10.1",
          model: SCOUT_TIP_MODEL,
          maxCostUsd: 2,
        });

        await expect(
          start(2).then((handle) => handle.result()),
        ).resolves.toMatchObject({
          reason: "already-attempted",
        });
        expect(refresh).toHaveBeenCalledTimes(1);
        await Worker.runReplayHistory(
          { workflowBundle },
          await published.fetchHistory(),
        );

        version = DataDragonTipVersion.parse("16.11.2");
        refresh.mockImplementationOnce(() => {
          throw new Error("WorkerShutdown during rollout");
        });
        await expect(
          start(2).then((handle) => handle.result()),
        ).rejects.toThrow();
        // ALLOW_DUPLICATE_FAILED_ONLY lets a failed/terminated patch run retry
        // instead of permanently poisoning the Data Dragon version.
        const retried = await start(2);
        await expect(retried.result()).resolves.toMatchObject({
          reason: "no-diff",
          dataDragonVersion: "16.11.2",
        });
        expect(refresh).toHaveBeenCalledTimes(3);
        await Worker.runReplayHistory(
          { workflowBundle },
          await retried.fetchHistory(),
        );
        // Once the patch completes cleanly, duplicates are still rejected.
        await expect(
          start(2).then((handle) => handle.result()),
        ).resolves.toMatchObject({
          reason: "already-attempted",
        });
        expect(refresh).toHaveBeenCalledTimes(3);
      });
    } finally {
      await environment.teardown();
    }
  }, 90_000);
});
