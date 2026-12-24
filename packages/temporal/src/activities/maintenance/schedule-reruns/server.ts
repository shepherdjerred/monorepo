import {
  ScheduleNotFoundError,
  ScheduleOverlapPolicy,
  WorkflowFailedError,
  type Client,
} from "@temporalio/client";
import { scheduleHealthReader } from "#activities/ops/temporal-schedules-client.ts";
import type { ScheduleRerunServer } from "./core.ts";

export function scheduleRerunServer(client: Client): ScheduleRerunServer {
  const reader = scheduleHealthReader(client);
  return {
    describeSchedule: async (id) => {
      try {
        const { state, info } = await reader.describeSchedule(id);
        return {
          paused: state.paused,
          recentActions: info.recentActions.map((entry) => ({
            scheduledAt: entry.scheduledAt,
            takenAt: entry.takenAt,
            workflowId: entry.action.workflow.workflowId,
            runId: entry.action.workflow.firstExecutionRunId,
          })),
          runningRunIds: info.runningActions.map(
            ({ workflow }) => workflow.firstExecutionRunId,
          ),
          nextSlot: info.nextActionTimes[0],
        };
      } catch (error: unknown) {
        if (error instanceof ScheduleNotFoundError) return;
        throw error;
      }
    },
    describeRun: reader.describeExecution,
    readFailure: async (workflowId, runId) => {
      try {
        await client.workflow.getHandle(workflowId, runId).result();
        return;
      } catch (error: unknown) {
        if (error instanceof WorkflowFailedError) return error.cause;
        throw error;
      }
    },
    trigger: async (id) => {
      await client.schedule.getHandle(id).trigger(ScheduleOverlapPolicy.SKIP);
    },
  };
}
