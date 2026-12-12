import { Context } from "@temporalio/activity";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { expect, test } from "vitest";
import { IntegrationError } from "@shepherdjerred/media/integrations/http";
import { mediaCall } from "#activities/media/call.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import {
  replayWorkflowHistory,
  runWorkflowWithActivityWorker,
} from "#workflows/test-support.ts";

const workflowPath = new URL("core.ts", import.meta.url).pathname;
const legacyPath = new URL(
  "series-pack/fixtures/acquisition-before-prepare.ts",
  import.meta.url,
).pathname;

test.each(["temporary", "unavailable", "direct", "invalid", "legacy"] as const)(
  "catalog %s preserves page checkpoints, sanitized terminal status and replay",
  async (mode) => {
    const environment = await TestWorkflowEnvironment.createTimeSkipping();
    const input = {
      operationId: crypto.randomUUID(),
      mediaId: crypto.randomUUID(),
      cursor: null,
      ...(mode === "legacy" || mode === "direct"
        ? {}
        : { periodicRefresh: true }),
    };
    const pages: (string | null)[] = [];
    const receipts: unknown[] = [];
    try {
      await runWorkflowWithActivityWorker(environment, {
        activityTaskQueue: TASK_QUEUES.MEDIA_NETWORK,
        workflowPath: mode === "legacy" ? legacyPath : workflowPath,
        activities: {
          refreshMediaCatalog: (request: { cursor: string | null }) =>
            mediaCall(async () => {
              pages.push(request.cursor);
              if (request.cursor === null)
                return { processed: 25, nextCursor: "0:25" };
              if (
                mode === "legacy" ||
                (mode === "temporary" && Context.current().info.attempt === 4)
              )
                return { processed: 1, nextCursor: null };
              const error = new IntegrationError(
                "tmdb",
                mode === "invalid"
                  ? "invalid-response"
                  : mode === "temporary"
                    ? "rate-limited"
                    : "unavailable",
                503,
                90,
              );
              error.cause = new Error("private-title-or-token");
              throw error;
            }, "refresh_catalog"),
          finishMediaOperation: (receipt: unknown) => {
            receipts.push(receipt);
            return Promise.resolve();
          },
        },
        execute: async () => {
          const handle = await environment.client.workflow.start(
            "refreshMediaCatalogWorkflow",
            {
              workflowId: `media-operation-${input.operationId}`,
              taskQueue: TASK_QUEUES.WORKFLOWS,
              args: [input],
            },
          );
          await (mode === "invalid" || mode === "direct"
            ? expect(handle.result()).rejects.toThrow()
            : handle.result());
          const history = await handle.fetchHistory();
          expect(JSON.stringify(history)).not.toContain(
            "private-title-or-token",
          );
          const refresh = history.events?.find(
            (event) =>
              event.activityTaskScheduledEventAttributes?.activityType?.name ===
              "refreshMediaCatalog",
          )?.activityTaskScheduledEventAttributes;
          expect(refresh?.retryPolicy?.maximumAttempts).toBe(
            mode === "legacy" ? 3 : 5,
          );
          await replayWorkflowHistory(workflowPath, handle);
        },
      });
      const unavailable = mode === "unavailable" || mode === "direct";
      const terminal = unavailable || mode === "invalid";
      expect(receipts).toEqual([
        {
          operationId: input.operationId,
          status: terminal ? "failed" : "completed",
          reason: unavailable
            ? "catalog_unavailable"
            : mode === "invalid"
              ? "catalog_invalid_response"
              : null,
        },
      ]);
      const retries = mode === "temporary" ? 4 : unavailable ? 5 : 1;
      expect(pages).toEqual([
        null,
        ...Array.from({ length: retries }, () => "0:25"),
      ]);
    } finally {
      await environment.teardown();
    }
  },
  60_000,
);
