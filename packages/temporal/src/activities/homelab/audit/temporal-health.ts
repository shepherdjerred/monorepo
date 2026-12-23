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

export function temporalFindings(
  namespaceHealth: readonly TemporalNamespaceHealth[],
  evidenceId: string,
): Finding[] {
  return namespaceHealth.flatMap((health) => [
    ...health.failed.map((workflow) => ({
      id: `temporal:${workflow.namespace}:${workflow.workflowId}:failure`,
      state:
        workflow.recoveredBy === undefined
          ? ("active" as const)
          : ("recovered" as const),
      severity:
        workflow.recoveredBy === undefined
          ? ("warning" as const)
          : ("info" as const),
      summary: `Temporal ${workflow.namespace} ${workflow.recoveredBy === undefined ? "unrecovered failure" : "recovered failure"}: ${workflow.workflowId}`,
      detail: `namespace=${workflow.namespace}; type=${workflow.workflowType}; run=${workflow.runId}; started=${workflow.startedAt}${workflow.recoveredBy === undefined ? "" : `; recovered by ${workflow.recoveredBy}`}`,
      evidenceReceiptIds: [evidenceId],
    })),
    ...health.stalled.map((workflow) => ({
      id: `temporal:${workflow.namespace}:${workflow.workflowId}:progress`,
      state:
        (workflow.stallReasons?.length ?? 0) > 0
          ? ("active" as const)
          : ("observing" as const),
      severity:
        (workflow.stallReasons?.length ?? 0) > 0
          ? ("warning" as const)
          : ("info" as const),
      summary: `Temporal ${workflow.namespace} ${(workflow.stallReasons?.length ?? 0) > 0 ? "stalled task" : "long-running workflow; no stalled task observed"}: ${workflow.workflowId}`,
      detail: `namespace=${workflow.namespace}; type=${workflow.workflowType}; run=${workflow.runId}; started=${workflow.startedAt}; ${(workflow.stallReasons ?? []).join("; ") || "Age alone does not establish a stall; waiting workflows and recent heartbeats remain informational."}`,
      evidenceReceiptIds: [evidenceId],
    })),
  ]);
}
