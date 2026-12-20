import {
  WorkflowNotFoundError,
  type Client,
  type ScheduleDescription,
  type WorkflowExecutionStatusName,
  type WorkflowExecutionInfo,
} from "@temporalio/client";
import { defineSearchAttributeKey } from "@temporalio/common";
import { Context } from "@temporalio/activity";
import { temporal } from "@temporalio/proto";
import { createTemporalReadClient } from "#client";
import {
  withScheduleReads,
  type ScheduleRead,
  type ScheduleReadScope,
} from "./temporal-schedule-reads.ts";
import {
  temporalNamespacesForMonitoring,
  type TemporalNamespace,
} from "#shared/infra/temporal-namespace.ts";
export type ScheduleExecutionObservation = {
  scheduledAt: string;
  workflowId: string;
  firstExecutionRunId: string;
  status: WorkflowExecutionStatusName | "MISSING";
  closedAt?: string;
};
export type ScheduleCompletedExecutionObservation = {
  scheduledAt: string;
  workflowId: string;
  closedAt?: string;
};
export type ScheduleCompletedAction = ScheduleCompletedExecutionObservation & {
  scheduleId: string;
};
type CompletedScheduleWorkflowExecution = Pick<
  WorkflowExecutionInfo,
  "workflowId" | "closeTime" | "typedSearchAttributes"
>;
export type ScheduleHealthObservation = {
  namespace: TemporalNamespace;
  scheduleId: string;
  workflowType: string;
  taskQueue: string;
  paused: boolean;
  pauseNote?: string;
  nextScheduledAt?: string;
  observedAt: string;
  numActionsTaken?: number;
  /** null means a cached running action could not be described. */
  running: boolean | null;
  actions: ScheduleExecutionObservation[];
  /** The audit retains all 24h completions; snapshots only need evidence for apparent first runs. */
  completedActions: ScheduleCompletedExecutionObservation[];
};
/** An injectable read-only adapter keeps SDK/protobuf data out of the mapper. */
export type ScheduleHealthReader = {
  withReadScope: <T>(
    scope: Pick<ScheduleReadScope, "signal" | "deadline">,
    operation: () => Promise<T>,
  ) => Promise<T>;
  list: () => AsyncIterable<{ scheduleId: string }>;
  describeSchedule: (
    scheduleId: string,
  ) => Promise<Pick<ScheduleDescription, "action" | "state" | "info">>;
  describeExecution: (
    workflowId: string,
    firstExecutionRunId: string,
  ) => Promise<{
    status: WorkflowExecutionStatusName | "MISSING";
    closedAt?: string;
  }>;
  listCompletedActions: (
    since: Date,
    firstForSchedule?: string,
  ) => Promise<ScheduleCompletedAction[]>;
};
export const TEMPORAL_SCHEDULED_BY_ID = defineSearchAttributeKey(
  "TemporalScheduledById",
  "KEYWORD",
);
const SCHEDULED_START_TIME = defineSearchAttributeKey(
  "TemporalScheduledStartTime",
  "DATETIME",
);
const SCHEDULE_AUDIT_LOOKBACK_MS = 24 * 60 * 60 * 1000;
const MAX_HISTORICAL_RUNS = 8;
type ScheduleRunDescription = {
  runId: string;
  raw: { workflowExecutionInfo?: { firstRunId?: string | null } | null };
  status: { name: WorkflowExecutionStatusName };
  closeTime?: Date;
};
function summarizeRun(description: ScheduleRunDescription) {
  return {
    status: description.status.name,
    ...(description.closeTime === undefined
      ? {}
      : { closedAt: description.closeTime.toISOString() }),
  };
}
function nextScheduledRun(close: temporal.api.history.v1.IHistoryEvent) {
  return (
    close.workflowExecutionContinuedAsNewEventAttributes?.newExecutionRunId ??
    close.workflowExecutionFailedEventAttributes?.newExecutionRunId ??
    close.workflowExecutionTimedOutEventAttributes?.newExecutionRunId ??
    close.workflowExecutionCompletedEventAttributes?.newExecutionRunId
  );
}
export async function readScheduledExecution(
  workflowId: string,
  firstExecutionRunId: string,
  describe: (runId?: string) => Promise<ScheduleRunDescription>,
  closeEvent: (
    runId: string,
  ) => Promise<temporal.api.history.v1.IHistoryEvent | undefined>,
): ReturnType<ScheduleHealthReader["describeExecution"]> {
  try {
    const belongsToAction = (description: ScheduleRunDescription) =>
      description.runId === firstExecutionRunId ||
      description.raw.workflowExecutionInfo?.firstRunId === firstExecutionRunId;
    const latest = await describe();
    if (belongsToAction(latest)) return summarizeRun(latest);
    // A reused workflow ID points to a different action. Follow only explicit
    // retry and Continue-As-New links starting from the scheduled run.
    const visited = new Set<string>();
    let runId = firstExecutionRunId;
    while (visited.size < MAX_HISTORICAL_RUNS) {
      if (visited.has(runId)) {
        throw new Error(
          `Temporal schedule execution ${workflowId} contains a run chain cycle`,
        );
      }
      visited.add(runId);
      const description = await describe(runId);
      if (description.runId !== runId || !belongsToAction(description))
        return { status: "UNKNOWN" };
      if (description.status.name === "RUNNING")
        return summarizeRun(description);
      const close = await closeEvent(runId);
      if (close === undefined) return { status: "UNKNOWN" };
      const nextRunId = nextScheduledRun(close);
      if (nextRunId == null || nextRunId === "")
        return summarizeRun(description);
      runId = nextRunId;
    }
    return { status: "UNKNOWN" };
  } catch (error: unknown) {
    if (error instanceof WorkflowNotFoundError) return { status: "MISSING" };
    throw error;
  }
}
export async function listCompletedScheduleActions(
  list: (options: {
    query: string;
    pageSize: number;
  }) => AsyncIterable<CompletedScheduleWorkflowExecution>,
  since: Date,
  firstForSchedule?: string,
): Promise<ScheduleCompletedAction[]> {
  const query = [
    firstForSchedule === undefined
      ? `${TEMPORAL_SCHEDULED_BY_ID.name} IS NOT NULL`
      : `${TEMPORAL_SCHEDULED_BY_ID.name} = ${JSON.stringify(firstForSchedule)}`,
    `TemporalScheduledStartTime > ${JSON.stringify(since.toISOString())}`,
    'ExecutionStatus = "Completed"',
  ].join(" AND ");
  const actions: ScheduleCompletedAction[] = [];
  const pageSize = firstForSchedule === undefined ? 1000 : 1;
  for await (const execution of list({ query, pageSize })) {
    const scheduleId = execution.typedSearchAttributes.get(
      TEMPORAL_SCHEDULED_BY_ID,
    );
    const scheduledAt =
      execution.typedSearchAttributes.get(SCHEDULED_START_TIME);
    if (scheduleId === undefined || scheduledAt === undefined) {
      throw new Error(
        `Scheduled execution ${execution.workflowId} is missing schedule identity or scheduled time`,
      );
    }
    actions.push({
      scheduleId,
      scheduledAt: scheduledAt.toISOString(),
      workflowId: execution.workflowId,
      ...(execution.closeTime === undefined
        ? {}
        : { closedAt: execution.closeTime.toISOString() }),
    });
    if (firstForSchedule !== undefined) break;
  }
  return actions;
}
export function scheduleHealthReader(client: Client): ScheduleHealthReader {
  return {
    withReadScope: ({ signal, deadline }, operation) =>
      client.connection.withAbortSignal(signal, () =>
        client.connection.withDeadline(deadline, operation),
      ),
    list: () => client.schedule.list(),
    describeSchedule: (id) => client.schedule.getHandle(id).describe(),
    describeExecution: (workflowId, firstExecutionRunId) =>
      readScheduledExecution(
        workflowId,
        firstExecutionRunId,
        (runId) => client.workflow.getHandle(workflowId, runId).describe(),
        async (runId) => {
          const response =
            await client.workflowService.getWorkflowExecutionHistory({
              namespace: client.options.namespace,
              execution: { workflowId, runId },
              historyEventFilterType:
                temporal.api.enums.v1.HistoryEventFilterType
                  .HISTORY_EVENT_FILTER_TYPE_CLOSE_EVENT,
              waitNewEvent: false,
            });
          return response.history?.events?.[0];
        },
      ),
    listCompletedActions: (since, firstForSchedule) =>
      listCompletedScheduleActions(
        (options) => client.workflow.list(options),
        since,
        firstForSchedule,
      ),
  };
}
export async function inspectScheduleHealth(
  reader: ScheduleHealthReader,
  namespace: TemporalNamespace,
  now: Date,
  options: { scope?: ScheduleReadScope; purpose?: "audit" | "snapshot" } = {},
): Promise<ScheduleHealthObservation[]> {
  const inspect = (scope: ScheduleReadScope) =>
    reader.withReadScope(scope, () =>
      inspectScheduleHealthInScope(reader, namespace, now, {
        read: scope.read,
        purpose: options.purpose ?? "audit",
      }),
    );
  return options.scope === undefined
    ? withScheduleReads(inspect)
    : inspect(options.scope);
}
async function inspectScheduleHealthInScope(
  reader: ScheduleHealthReader,
  namespace: TemporalNamespace,
  now: Date,
  { read, purpose }: { read: ScheduleRead; purpose: "audit" | "snapshot" },
): Promise<ScheduleHealthObservation[]> {
  const ids = await read(async () => {
    const entries: string[] = [];
    for await (const entry of reader.list()) entries.push(entry.scheduleId);
    return entries;
  });
  if (new Set(ids).size !== ids.length)
    throw new Error(`Duplicate schedules in ${namespace}`);
  const completedBySchedule = new Map<
    string,
    ScheduleCompletedExecutionObservation[]
  >();
  const since = new Date(now.getTime() - SCHEDULE_AUDIT_LOOKBACK_MS);
  const auditCompletions =
    purpose === "audit"
      ? await read(() => reader.listCompletedActions(since))
      : [];
  for (const { scheduleId, ...action } of auditCompletions) {
    const actions = completedBySchedule.get(scheduleId) ?? [];
    actions.push(action);
    completedBySchedule.set(scheduleId, actions);
  }
  const executions = new Map<
    string,
    ReturnType<ScheduleHealthReader["describeExecution"]>
  >();
  const describeExecution = (workflowId: string, firstRunId: string) => {
    const key = JSON.stringify([workflowId, firstRunId]);
    let execution = executions.get(key);
    if (execution === undefined) {
      execution = read(() => reader.describeExecution(workflowId, firstRunId));
      executions.set(key, execution);
    }
    return execution;
  };
  return await Promise.all(
    ids.map(async (scheduleId): Promise<ScheduleHealthObservation> => {
      const description = await read(async () => {
        try {
          return await reader.describeSchedule(scheduleId);
        } catch (error: unknown) {
          const detail = error instanceof Error ? error.message : String(error);
          throw new Error(
            `Temporal schedule ${namespace}/${scheduleId}: ${detail}`,
            { cause: error },
          );
        }
      });
      // Do not trust Schedule's cached workflow status. It can still report
      // RUNNING after Workflow Describe has already observed completion.
      const actions = await Promise.all(
        description.info.recentActions.map(
          async (action): Promise<ScheduleExecutionObservation> => {
            const execution = await describeExecution(
              action.action.workflow.workflowId,
              action.action.workflow.firstExecutionRunId,
            );
            return {
              scheduledAt: action.scheduledAt.toISOString(),
              workflowId: action.action.workflow.workflowId,
              firstExecutionRunId: action.action.workflow.firstExecutionRunId,
              ...execution,
            };
          },
        ),
      );
      const recentRuns = new Set(
        actions.map((action) =>
          JSON.stringify([action.workflowId, action.firstExecutionRunId]),
        ),
      );
      // Running actions can outlive the recent-action ring. Describe these
      // separately without inventing a scheduledAt ordering for them.
      const olderRunning = await Promise.all(
        description.info.runningActions
          .filter(
            ({ workflow }) =>
              !recentRuns.has(
                JSON.stringify([
                  workflow.workflowId,
                  workflow.firstExecutionRunId,
                ]),
              ),
          )
          .map((action) =>
            describeExecution(
              action.workflow.workflowId,
              action.workflow.firstExecutionRunId,
            ),
          ),
      );
      const runningStatuses = [...actions, ...olderRunning].map(
        (action) => action.status,
      );
      const running = olderRunning.some(
        (action) =>
          action.status === "MISSING" ||
          action.status === "UNKNOWN" ||
          action.status === "UNSPECIFIED",
      )
        ? null
        : runningStatuses.includes("RUNNING");
      // The current-health mapper only consults historical completions when
      // deciding if a schedule with empty history has genuinely never run.
      const completedActions =
        purpose === "snapshot" &&
        running === false &&
        actions.length === 0 &&
        description.info.numActionsTaken === 0
          ? await read(() => reader.listCompletedActions(since, scheduleId))
          : (completedBySchedule.get(scheduleId) ?? []);
      return {
        namespace,
        scheduleId,
        workflowType: description.action.workflowType,
        taskQueue: description.action.taskQueue,
        paused: description.state.paused,
        ...(description.state.note === undefined
          ? {}
          : { pauseNote: description.state.note }),
        ...(description.info.nextActionTimes[0] === undefined
          ? {}
          : {
              nextScheduledAt:
                description.info.nextActionTimes[0].toISOString(),
            }),
        observedAt: now.toISOString(),
        numActionsTaken: description.info.numActionsTaken,
        actions,
        completedActions,
        running,
      };
    }),
  );
}
export async function readTemporalScheduleHealth(
  activeNamespace: TemporalNamespace,
  now: Date,
): Promise<ScheduleHealthObservation[]> {
  return await withScheduleReads(
    async (scope) => {
      const groups = await Promise.all(
        temporalNamespacesForMonitoring(activeNamespace).map(
          async (namespace) => {
            const client = await scope.read(() =>
              createTemporalReadClient(namespace),
            );
            return await inspectScheduleHealth(
              scheduleHealthReader(client),
              namespace,
              now,
              { scope, purpose: "snapshot" },
            );
          },
        ),
      );
      return groups.flat();
    },
    { signal: Context.current().cancellationSignal },
  );
}
