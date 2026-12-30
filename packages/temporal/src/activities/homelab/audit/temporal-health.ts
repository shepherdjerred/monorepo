import type {
  WorkflowExecutionDescription,
  WorkflowExecutionInfo,
} from "@temporalio/client";
import { withBoundedTemporalReadClient } from "#client";
import type { TemporalNamespace } from "#shared/infra/temporal-namespace.ts";
import type { ReportEnvelopeV1 } from "#shared/reports/report.ts";
import { withScheduleReads } from "#activities/ops/temporal-schedule-reads.ts";
import {
  inspectScheduleHealth,
  scheduleHealthReader,
  TEMPORAL_SCHEDULED_BY_ID,
  type ScheduleHealthObservation,
  type ScheduleHealthReader,
} from "#activities/ops/temporal-schedules-client.ts";
import {
  temporalFailureRecovery,
  temporalStallReasons,
  type AuditTemporalExecution,
} from "./temporal-state.ts";
import type { temporalHealthQueries } from "./temporal-queries.ts";

type Finding = ReportEnvelopeV1["findings"][number];

export type TemporalNamespaceHealth = {
  namespace: TemporalNamespace;
  failed: AuditTemporalExecution[];
  stalled: AuditTemporalExecution[];
  scheduleCount: number;
};

export type TemporalNamespaceDependencies = {
  reader: ScheduleHealthReader;
  listWorkflows: (
    query: string,
  ) => AsyncIterable<
    Pick<
      WorkflowExecutionInfo,
      | "workflowId"
      | "runId"
      | "type"
      | "startTime"
      | "typedSearchAttributes"
      | "raw"
    >
  >;
  describeWorkflow: (
    workflowId: string,
    runId?: string,
  ) => Promise<{
    runId: string;
    status: Pick<WorkflowExecutionDescription["status"], "name">;
    raw: WorkflowExecutionDescription["raw"];
  }>;
  now?: Date;
};

async function attachFailedScheduleCompletions(
  reader: ScheduleHealthReader,
  schedules: readonly ScheduleHealthObservation[],
  failed: readonly AuditTemporalExecution[],
): Promise<void> {
  const scheduleById = new Map(
    schedules.map((schedule) => [schedule.scheduleId, schedule]),
  );
  const earliestFailedBySchedule = new Map<string, number>();
  for (const workflow of failed) {
    if (workflow.scheduleId === undefined) continue;
    if (!scheduleById.has(workflow.scheduleId)) continue;
    const startedAtMs = Date.parse(workflow.startedAt);
    if (Number.isNaN(startedAtMs)) continue;
    const previous = earliestFailedBySchedule.get(workflow.scheduleId);
    if (previous === undefined || startedAtMs < previous) {
      earliestFailedBySchedule.set(workflow.scheduleId, startedAtMs);
    }
  }
  if (earliestFailedBySchedule.size === 0) return;

  await withScheduleReads((scope) =>
    reader.withReadScope(scope, () =>
      Promise.all(
        [...earliestFailedBySchedule.entries()].map(
          async ([scheduleId, earliestStartedAtMs]) => {
            const schedule = scheduleById.get(scheduleId);
            if (schedule === undefined) return;
            const completed = await scope.read(() =>
              reader.listCompletedActions(
                new Date(earliestStartedAtMs),
                scheduleId,
              ),
            );
            const existingIds = new Set(
              schedule.completedActions.map((action) => action.workflowId),
            );
            for (const action of completed) {
              if (!existingIds.has(action.workflowId)) {
                schedule.completedActions.push({
                  scheduledAt: action.scheduledAt,
                  workflowId: action.workflowId,
                  ...(action.closedAt === undefined
                    ? {}
                    : { closedAt: action.closedAt }),
                });
                existingIds.add(action.workflowId);
              }
            }
          },
        ),
      ),
    ),
  );
}

export async function collectTemporalNamespaceWithDeps(
  namespace: TemporalNamespace,
  queries: ReturnType<typeof temporalHealthQueries>,
  deps: TemporalNamespaceDependencies,
): Promise<TemporalNamespaceHealth> {
  const failed: AuditTemporalExecution[] = [];
  const stalled: AuditTemporalExecution[] = [];
  const collectExecutions = async (
    query: string,
    destination: AuditTemporalExecution[],
  ): Promise<void> => {
    for await (const workflow of deps.listWorkflows(query)) {
      const scheduleId = workflow.typedSearchAttributes.get(
        TEMPORAL_SCHEDULED_BY_ID,
      );
      destination.push({
        namespace,
        workflowId: workflow.workflowId,
        runId: workflow.runId,
        ...(scheduleId === undefined ? {} : { scheduleId }),
        ...(workflow.raw.firstRunId === undefined ||
        workflow.raw.firstRunId === null ||
        workflow.raw.firstRunId === ""
          ? {}
          : { firstRunId: workflow.raw.firstRunId }),
        workflowType: workflow.type,
        startedAt: workflow.startTime.toISOString(),
      });
    }
  };
  const now = deps.now ?? new Date();
  const [schedules] = await Promise.all([
    inspectScheduleHealth(deps.reader, namespace, now, { purpose: "snapshot" }),
    collectExecutions(queries.failed, failed),
    collectExecutions(queries.stalled, stalled),
  ]);
  await attachFailedScheduleCompletions(deps.reader, schedules, failed);
  const executions = [...failed, ...stalled];
  for (let offset = 0; offset < executions.length; offset += 4) {
    await Promise.all(
      executions.slice(offset, offset + 4).map(async (workflow) => {
        const latest = await deps.describeWorkflow(workflow.workflowId);
        if (failed.includes(workflow)) {
          const recoveredBy = temporalFailureRecovery(
            workflow,
            latest,
            schedules,
            now,
          );
          if (recoveredBy !== undefined) workflow.recoveredBy = recoveredBy;
        } else {
          const exact =
            latest.runId === workflow.runId
              ? latest
              : await deps.describeWorkflow(
                  workflow.workflowId,
                  workflow.runId,
                );
          workflow.stallReasons = temporalStallReasons(exact, now);
        }
      }),
    );
  }
  return { namespace, failed, stalled, scheduleCount: schedules.length };
}

/** Strictly below `collectHomelabAuditEvidence`'s 8-minute `startToCloseTimeout`. */
const TEMPORAL_HEALTH_DEADLINE_MS = 90_000;

export async function collectTemporalNamespace(
  namespace: TemporalNamespace,
  queries: ReturnType<typeof temporalHealthQueries>,
): Promise<TemporalNamespaceHealth> {
  return await withBoundedTemporalReadClient(
    namespace,
    TEMPORAL_HEALTH_DEADLINE_MS,
    async (client) =>
      await collectTemporalNamespaceWithDeps(namespace, queries, {
        reader: scheduleHealthReader(client),
        listWorkflows: (query) => client.workflow.list({ query }),
        describeWorkflow: (workflowId, runId) =>
          client.workflow.getHandle(workflowId, runId).describe(),
      }),
  );
}

function newestExecution(
  executions: readonly AuditTemporalExecution[],
): AuditTemporalExecution {
  const sorted = executions.toSorted((left, right) =>
    right.startedAt.localeCompare(left.startedAt),
  );
  const newest = sorted[0];
  if (newest === undefined) {
    throw new Error("Expected at least one Temporal execution in group");
  }
  return newest;
}

function groupExecutions<T extends AuditTemporalExecution>(
  executions: readonly T[],
  keyOf: (execution: T) => string,
): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const execution of executions) {
    const key = keyOf(execution);
    const bucket = groups.get(key);
    if (bucket === undefined) {
      groups.set(key, [execution]);
    } else {
      bucket.push(execution);
    }
  }
  return groups;
}

function failedTemporalFindings(
  health: TemporalNamespaceHealth,
  evidenceId: string,
): Finding[] {
  const grouped = groupExecutions(health.failed, (workflow) => {
    const kind = workflow.recoveredBy === undefined ? "active" : "recovered";
    const groupKey = workflow.scheduleId ?? workflow.workflowType;
    return `${workflow.namespace}\0${groupKey}\0${kind}`;
  });
  return [...grouped.values()].map((group) => {
    const workflow = newestExecution(group);
    const count = group.length;
    const recovered = workflow.recoveredBy !== undefined;
    const label = recovered ? "recovered failure" : "unrecovered failure";
    const groupSuffix =
      count === 1 ? "" : ` (${count.toString()} runs in 24h; latest)`;
    const countDetail = count === 1 ? "" : `; occurrences=${count.toString()}`;
    return {
      id:
        count === 1
          ? `temporal:${workflow.namespace}:${workflow.workflowId}:failure`
          : `temporal:${workflow.namespace}:${workflow.scheduleId ?? workflow.workflowType}:${recovered ? "recovered" : "active"}:failure`,
      state: recovered ? ("recovered" as const) : ("active" as const),
      severity: recovered ? ("info" as const) : ("warning" as const),
      summary: `Temporal ${workflow.namespace} ${label}: ${count === 1 ? workflow.workflowId : (workflow.scheduleId ?? workflow.workflowType)}${groupSuffix}`,
      detail: `namespace=${workflow.namespace}; type=${workflow.workflowType}; workflowId=${workflow.workflowId}; run=${workflow.runId}; started=${workflow.startedAt}${countDetail}${workflow.recoveredBy === undefined ? "" : `; recovered by ${workflow.recoveredBy}`}`,
      evidenceReceiptIds: [evidenceId],
    };
  });
}

function stalledTemporalFindings(
  health: TemporalNamespaceHealth,
  evidenceId: string,
): Finding[] {
  const activeStalled = health.stalled.filter(
    (workflow) => (workflow.stallReasons?.length ?? 0) > 0,
  );
  const observing = health.stalled.filter(
    (workflow) => (workflow.stallReasons?.length ?? 0) === 0,
  );
  const observingGroups = groupExecutions(
    observing,
    (workflow) => `${workflow.namespace}\0${workflow.workflowType}`,
  );
  return [
    ...activeStalled.map((workflow) => ({
      id: `temporal:${workflow.namespace}:${workflow.workflowId}:progress`,
      state: "active" as const,
      severity: "warning" as const,
      summary: `Temporal ${workflow.namespace} stalled task: ${workflow.workflowId}`,
      detail: `namespace=${workflow.namespace}; type=${workflow.workflowType}; run=${workflow.runId}; started=${workflow.startedAt}; ${(workflow.stallReasons ?? []).join("; ")}`,
      evidenceReceiptIds: [evidenceId],
    })),
    ...[...observingGroups.values()].map((group) => {
      const workflow = newestExecution(group);
      const count = group.length;
      const countSuffix =
        count === 1 ? "" : ` (${count.toString()} workflows; newest shown)`;
      const countDetail =
        count === 1 ? "" : `; occurrences=${count.toString()}`;
      return {
        id:
          count === 1
            ? `temporal:${workflow.namespace}:${workflow.workflowId}:progress`
            : `temporal:${workflow.namespace}:${workflow.workflowType}:observing:progress`,
        state: "observing" as const,
        severity: "info" as const,
        summary: `Temporal ${workflow.namespace} long-running workflow; no stalled task observed: ${count === 1 ? workflow.workflowId : workflow.workflowType}${countSuffix}`,
        detail: `namespace=${workflow.namespace}; type=${workflow.workflowType}; run=${workflow.runId}; started=${workflow.startedAt}${countDetail}; Age alone does not establish a stall; waiting workflows and recent heartbeats remain informational.`,
        evidenceReceiptIds: [evidenceId],
      };
    }),
  ];
}

export function temporalFindings(
  namespaceHealth: readonly TemporalNamespaceHealth[],
  evidenceId: string,
): Finding[] {
  return namespaceHealth.flatMap((health) => [
    ...failedTemporalFindings(health, evidenceId),
    ...stalledTemporalFindings(health, evidenceId),
  ]);
}
