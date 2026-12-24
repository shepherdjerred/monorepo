import { withBoundedTemporalClient } from "#client";
import { createActivityObservability } from "#activities/activity-observability.ts";
import { scheduleRerunsEnabled } from "#config/schedule-reruns.ts";
import {
  clearRerunState,
  publishRerunState,
  temporalScheduleRerunsStartedTotal,
} from "#observability/schedule-reruns/metrics-schedule-reruns.ts";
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
  ScheduleRerunPlan,
  TriggerRerunInput,
  TriggerRerunResult,
} from "#shared/schedule-reruns/types.ts";
import {
  assessReruns,
  triggerRerun,
  type ScheduleRerunServer,
} from "./core.ts";
import { scheduleRerunServer } from "./server.ts";

/** Below both Activities' one-minute start-to-close timeout. */
const CLIENT_DEADLINE_MS = 45_000;

const { jsonLog } = createActivityObservability(
  "schedule-reruns",
  "scheduleReruns",
);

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

export type ScheduleRerunActivities = typeof scheduleRerunActivities;

export const scheduleRerunActivities = {
  /** Reads the opted-in schedules and publishes their state; starts nothing. */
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

  /** Never retried by the Workflow: a lost reply may still be a started run. */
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
