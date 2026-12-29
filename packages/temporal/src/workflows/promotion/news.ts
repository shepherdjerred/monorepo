import { WorkflowExecutionAlreadyStartedError } from "@temporalio/common";
import {
  executeChild,
  proxyActivities,
  sleep,
  workflowInfo,
} from "@temporalio/workflow";
import type {
  stormNewsAgentActivities,
  stormNewsControlActivities,
} from "#activities/promotion/news/index.ts";
import { PROMOTION_TIMEZONE } from "#shared/promotion/execution-health.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { runStormPromotion } from "./index.ts";

const control = proxyActivities<typeof stormNewsControlActivities>({
  taskQueue: TASK_QUEUES.PROMOTION_CONTROL,
  startToCloseTimeout: "2 minutes",
  retry: { maximumAttempts: 3 },
});
const agent = proxyActivities<typeof stormNewsAgentActivities>({
  taskQueue: TASK_QUEUES.PROMOTION,
  startToCloseTimeout: "25 minutes",
  heartbeatTimeout: "2 minutes",
  retry: { maximumAttempts: 1 },
});

export async function scanStormWeeklyNews() {
  const through = workflowInfo().startTime;
  const id = new Intl.DateTimeFormat("en-CA", {
    timeZone: PROMOTION_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(through);
  for (let attempt = 1; attempt <= 3; attempt++) {
    const occurrenceId = `${workflowInfo().runId}/${String(attempt)}`;
    try {
      const cycle = await control.prepareStormNewsCycle({
        id,
        through: through.toISOString(),
      });
      if (cycle === null || cycle.completed) return;
      await agent.scanStormNews({
        id,
        occurrenceId,
        at: new Date().toISOString(),
      });
      return;
    } catch (error) {
      const result = await control.recordStormNewsFailure({
        id,
        occurrenceId,
        at: new Date().toISOString(),
      });
      if (result.completed) return;
      if (attempt === 3) throw error;
      await sleep("24 hours");
    }
  }
}

export async function publishStormWeeklyNews() {
  const due = await control.listDueStormNews();
  const outcomes = await Promise.allSettled(
    due.map(async ({ targetId, news }) => {
      try {
        const result = await executeChild(runStormPromotion, {
          workflowId: `storm-promotion/${targetId}`,
          args: [{ targetId, news, mode: "run", scheduled: true }],
          taskQueue: TASK_QUEUES.WORKFLOWS,
        });
        if (result.status === "verified")
          await control.settleStormNewsPublication({ ...news, targetId });
      } catch (error) {
        if (!(error instanceof WorkflowExecutionAlreadyStartedError))
          throw error;
      }
    }),
  );
  for (const outcome of outcomes)
    if (outcome.status === "rejected") throw outcome.reason;
}
