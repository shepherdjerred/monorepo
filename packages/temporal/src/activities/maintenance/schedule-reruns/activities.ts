import {
  ScheduleNotFoundError,
  ScheduleOverlapPolicy,
  WorkflowFailedError,
  type Client,
} from "@temporalio/client";
import { withBoundedTemporalClient } from "#client";
import { createActivityObservability } from "#activities/activity-observability.ts";
import { scheduleHealthReader } from "#activities/ops/temporal-schedules-client.ts";
import {
  clearRerunState,
  publishRerunState,
  temporalScheduleRerunsStartedTotal,
} from "#observability/metrics-schedules.ts";
import {
  rerunnableSchedules,
  type RerunnableSchedule,
} from "#schedules/reruns/policy.ts";
import { SCHEDULES } from "#schedules/schedule-definitions.ts";
import {
  parseTemporalNamespace,
  type TemporalNamespace,
} from "#shared/infra/temporal-namespace.ts";
import type {
  ScheduleRerunActivities,
  ScheduleRerunPlan,
  TriggerRerunInput,
  TriggerRerunResult,
} from "#shared/schedule-reruns/types.ts";
import {
  assessReruns,
  triggerRerun,
  type ScheduleRerunServer,
} from "./core.ts";
import { scheduleRerunsEnabled } from "./enabled.ts";

/** Below both Activities' one-minute start-to-close timeout. */
const CLIENT_DEADLINE_MS = 45_000;

const { jsonLog } = createActivityObservability(
  "schedule-reruns",
  "scheduleReruns",
);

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

function withServer<Result>(
  operation: (
    server: ScheduleRerunServer,
    schedules: readonly RerunnableSchedule[],
    namespace: TemporalNamespace,
  ) => Promise<Result>,
): Promise<Result> {
  const namespace = parseTemporalNamespace(Bun.env["TEMPORAL_NAMESPACE"]);
  const schedules = rerunnableSchedules(
    SCHEDULES.filter(
      (schedule) => namespace === "dev" || schedule.namespace === namespace,
    ),
  );
  return withBoundedTemporalClient(namespace, CLIENT_DEADLINE_MS, (client) =>
    operation(scheduleRerunServer(client), schedules, namespace),
  );
}

export const scheduleRerunActivities: ScheduleRerunActivities = {
  async planScheduleReruns(): Promise<ScheduleRerunPlan> {
    if (!(await scheduleRerunsEnabled())) {
      clearRerunState();
      return { enabled: false, assessments: [] };
    }
    return withServer(async (server, schedules, namespace) => {
      const assessments = await assessReruns(server, schedules, new Date());
      publishRerunState(namespace, assessments);
      return { enabled: true, assessments };
    });
  },

  async triggerScheduleRerun(
    input: TriggerRerunInput,
  ): Promise<TriggerRerunResult> {
    if (!(await scheduleRerunsEnabled())) return { started: false };
    return withServer(async (server, schedules, namespace) => {
      const result = await triggerRerun(server, schedules, input, new Date());
      if (result.started)
        temporalScheduleRerunsStartedTotal.inc({
          temporal_namespace: namespace,
          schedule_id: input.scheduleId,
        });
      jsonLog("info", "Schedule rerun trigger", { ...input, ...result });
      return result;
    });
  },
};
