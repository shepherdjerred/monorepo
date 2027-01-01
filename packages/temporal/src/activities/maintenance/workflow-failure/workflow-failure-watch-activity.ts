import * as Sentry from "@sentry/bun";
import { Context } from "@temporalio/activity";
import { z } from "zod/v4";
import { withActivityHeartbeat } from "#activities/activity-heartbeat.ts";
import { withBoundedTemporalReadClient } from "#client";
import {
  createAlertmanagerPoster,
  type AlertPoster,
} from "#lib/alertmanager.ts";
import {
  DEFAULT_LOOKBACK_MS,
  pollWorkflowFailuresOnce,
  readTtlMs,
  requiredEnv,
  type PollWorkflowFailuresResult,
} from "./workflow-failure-watch.ts";
import { createWorkflowFailureReporter } from "./workflow-failure-report.ts";
import {
  parseWorkflowFailureWatchCheckpoints,
  parseWorkflowFailureWatchLookbackSince,
  parseWorkflowTaskFailureCheckpoints,
  parseWorkflowTaskFailureCursor,
  serializedCheckpoints,
  serializedWorkflowTaskFailureCheckpoints,
  serializeWorkflowTaskFailureCursor,
  WorkflowTaskFailureCursorSchema,
  type SerializedWorkflowTaskFailureCursor,
  type WorkflowFailureWatchCheckpoints,
  type WorkflowFailureWatchCheckpoint,
  type WorkflowTaskFailureCheckpoint,
  type WorkflowTaskFailureCheckpoints,
} from "./workflow-failure-watch-checkpoint.ts";
import {
  pollWorkflowTaskFailuresOnce,
  reportWorkflowTaskFailureToErrors,
} from "./workflow-task-failures.ts";
import {
  parseTemporalNamespace,
  TemporalNamespaceSchema,
  temporalNamespacesForMonitoring,
  type TemporalNamespace,
} from "#shared/infra/temporal-namespace.ts";
import type { WorkflowVisibilityClient } from "#shared/infra/workflow-visibility-client.ts";
import { withWorkflowFailureRpcTimeout } from "./workflow-failure-watch-timeout.ts";

const HEARTBEAT_INTERVAL_MS = 10_000;
const PREVIOUS_CURSOR_RPC_TIMEOUT_MS = 10_000;
/** Strictly below `pollWorkflowFailures`'s 2-minute `startToCloseTimeout`. */
const PREVIOUS_CURSOR_CLIENT_DEADLINE_MS = 25_000;
const NAMESPACE_POLL_CLIENT_DEADLINE_MS = 45_000;

const PreviousWorkflowTaskCursorsResultSchema = z.object({
  workflowTaskCursors: z
    .record(TemporalNamespaceSchema, WorkflowTaskFailureCursorSchema)
    .optional(),
});

function checkpointForPolling(
  checkpoint: WorkflowFailureWatchCheckpoints[TemporalNamespace],
): WorkflowFailureWatchCheckpoint | undefined {
  if (checkpoint === undefined) return undefined;
  return "closeTime" in checkpoint
    ? { detailedAlertsConsumed: 0, cursor: checkpoint }
    : checkpoint;
}

async function loadPreviousWorkflowTaskCursors(
  client: WorkflowVisibilityClient,
): Promise<WorkflowTaskFailureCheckpoints> {
  try {
    const iterator = client.workflow
      .list({
        query:
          'TemporalScheduledById = "temporal-failure-watch" AND ExecutionStatus = "Completed"',
        pageSize: 1,
      })
      [Symbol.asyncIterator]();
    const first = await withWorkflowFailureRpcTimeout(
      iterator.next(),
      "load-previous-workflow-task-cursors-list",
      PREVIOUS_CURSOR_RPC_TIMEOUT_MS,
    );
    if (first.done === true) return {};
    const result = await withWorkflowFailureRpcTimeout(
      client.workflow
        .getHandle(first.value.workflowId, first.value.runId)
        .result(),
      "load-previous-workflow-task-cursors-result",
      PREVIOUS_CURSOR_RPC_TIMEOUT_MS,
    );
    const parsed = PreviousWorkflowTaskCursorsResultSchema.safeParse(result);
    if (!parsed.success || parsed.data.workflowTaskCursors === undefined) {
      return {};
    }
    const seeded: WorkflowTaskFailureCheckpoints = {};
    for (const [namespace, cursor] of Object.entries(
      parsed.data.workflowTaskCursors,
    )) {
      const parsedNamespace = TemporalNamespaceSchema.parse(namespace);
      seeded[parsedNamespace] = {
        inspectedExecutions: 0,
        reportedFailures: 0,
        cursor: parseWorkflowTaskFailureCursor(cursor),
      };
    }
    return seeded;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(
      JSON.stringify({
        level: "warning",
        msg: "failed to load previous workflow task cursor; scanning from start",
        component: "temporal-workflow-task-failure-watch",
        error: message,
      }),
    );
    return {};
  }
}

type RunPollWorkflowFailuresInput = {
  readonly checkpoints: WorkflowFailureWatchCheckpoints;
  readonly workflowTaskCheckpoints: WorkflowTaskFailureCheckpoints;
  readonly hasHeartbeatWorkflowTaskCheckpoints: boolean;
  readonly lookbackSince: Date;
  readonly onCheckpoint: (
    namespace: TemporalNamespace,
    checkpoint: WorkflowFailureWatchCheckpoint,
  ) => void;
  readonly onWorkflowTaskCheckpoint: (
    namespace: TemporalNamespace,
    checkpoint: WorkflowTaskFailureCheckpoint,
  ) => void;
};

async function runPollWorkflowFailuresImpl(
  input: RunPollWorkflowFailuresInput,
): Promise<PollWorkflowFailuresResult> {
  const {
    checkpoints,
    workflowTaskCheckpoints,
    hasHeartbeatWorkflowTaskCheckpoints,
    lookbackSince,
    onCheckpoint,
    onWorkflowTaskCheckpoint,
  } = input;
  const poster: AlertPoster = createAlertmanagerPoster(
    requiredEnv("ALERTMANAGER_URL"),
  );
  const activeNamespace = parseTemporalNamespace(Bun.env["TEMPORAL_NAMESPACE"]);
  const namespaces = temporalNamespacesForMonitoring(activeNamespace);
  const previousCursors = hasHeartbeatWorkflowTaskCheckpoints
    ? {}
    : await withBoundedTemporalReadClient(
        activeNamespace,
        PREVIOUS_CURSOR_CLIENT_DEADLINE_MS,
        async (client) =>
          await loadPreviousWorkflowTaskCursors({ workflow: client.workflow }),
      );
  const aggregate: PollWorkflowFailuresResult = {
    scanned: 0,
    alerted: 0,
    errored: 0,
    overflowed: false,
  };
  const nextWorkflowTaskCursors: Partial<
    Record<TemporalNamespace, SerializedWorkflowTaskFailureCursor>
  > = {};
  let workflowTaskReported = 0;
  for (const namespace of namespaces) {
    await withBoundedTemporalReadClient(
      namespace,
      NAMESPACE_POLL_CLIENT_DEADLINE_MS,
      async (temporalClient) => {
        const client: WorkflowVisibilityClient = {
          workflow: temporalClient.workflow,
        };
        const checkpoint = checkpointForPolling(checkpoints[namespace]);
        const now = new Date();
        const result = await pollWorkflowFailuresOnce(client, poster, {
          namespace,
          now,
          lookbackMs: DEFAULT_LOOKBACK_MS,
          lookbackSince,
          ttlMs: readTtlMs(),
          onCheckpoint: (nextCheckpoint) => {
            onCheckpoint(namespace, nextCheckpoint);
          },
          onWorkflowTaskFailure: (failure) => {
            workflowTaskReported += 1;
            reportWorkflowTaskFailureToErrors(failure);
          },
          onWorkflowFailure: createWorkflowFailureReporter(now),
          ...(checkpoint === undefined ? {} : { checkpoint }),
        });
        aggregate.scanned += result.scanned;
        aggregate.alerted += result.alerted;
        aggregate.errored += result.errored;
        aggregate.overflowed ||= result.overflowed;

        const taskCheckpoint =
          workflowTaskCheckpoints[namespace] ?? previousCursors[namespace];
        const taskResult = await pollWorkflowTaskFailuresOnce(
          client,
          (failure) => {
            workflowTaskReported += 1;
            reportWorkflowTaskFailureToErrors(failure);
          },
          {
            namespace,
            onCheckpoint: (nextCheckpoint) => {
              onWorkflowTaskCheckpoint(namespace, nextCheckpoint);
            },
            ...(taskCheckpoint === undefined
              ? {}
              : { checkpoint: taskCheckpoint }),
          },
        );
        if (taskResult.nextCursor !== undefined) {
          nextWorkflowTaskCursors[namespace] =
            serializeWorkflowTaskFailureCursor(taskResult.nextCursor);
        }
      },
    );
  }
  if (workflowTaskReported > 0 || aggregate.scanned > 0) {
    await Sentry.flush(2000);
  }
  return Object.keys(nextWorkflowTaskCursors).length > 0
    ? { ...aggregate, workflowTaskCursors: nextWorkflowTaskCursors }
    : aggregate;
}

export type WorkflowFailureWatchActivities =
  typeof workflowFailureWatchActivities;

export const workflowFailureWatchActivities = {
  async pollWorkflowFailures(): Promise<PollWorkflowFailuresResult> {
    const start = Date.now();
    const heartbeatDetails: unknown = Context.current().info.heartbeatDetails;
    const checkpoints: WorkflowFailureWatchCheckpoints =
      parseWorkflowFailureWatchCheckpoints(heartbeatDetails);
    const workflowTaskCheckpoints: WorkflowTaskFailureCheckpoints =
      parseWorkflowTaskFailureCheckpoints(heartbeatDetails);
    const hasHeartbeatWorkflowTaskCheckpoints =
      Object.keys(workflowTaskCheckpoints).length > 0;
    let lookbackSince =
      parseWorkflowFailureWatchLookbackSince(heartbeatDetails) ??
      new Date(start - DEFAULT_LOOKBACK_MS);
    const sendHeartbeat = (): void => {
      Context.current().heartbeat({
        phase: "pollWorkflowFailures",
        elapsedMs: Date.now() - start,
        lookbackSince: lookbackSince.toISOString(),
        checkpoints: serializedCheckpoints(checkpoints),
        workflowTaskCheckpoints: serializedWorkflowTaskFailureCheckpoints(
          workflowTaskCheckpoints,
        ),
      });
    };
    return await withActivityHeartbeat(
      {
        intervalMs: HEARTBEAT_INTERVAL_MS,
        immediate: true,
        heartbeat: sendHeartbeat,
      },
      () =>
        runPollWorkflowFailuresImpl({
          checkpoints,
          workflowTaskCheckpoints,
          hasHeartbeatWorkflowTaskCheckpoints,
          lookbackSince,
          onCheckpoint: (namespace, nextCheckpoint) => {
            checkpoints[namespace] = nextCheckpoint;
            lookbackSince =
              nextCheckpoint.cursor?.lookbackSince ?? lookbackSince;
            sendHeartbeat();
          },
          onWorkflowTaskCheckpoint: (namespace, nextCheckpoint) => {
            workflowTaskCheckpoints[namespace] = nextCheckpoint;
            sendHeartbeat();
          },
        }),
    );
  },
};
