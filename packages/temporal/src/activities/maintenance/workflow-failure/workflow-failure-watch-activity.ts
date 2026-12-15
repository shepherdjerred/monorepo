import * as Sentry from "@sentry/bun";
import { Context } from "@temporalio/activity";
import { createTemporalVisibilityClient } from "#client";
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
import {
  parseWorkflowFailureWatchCheckpoints,
  parseWorkflowFailureWatchLookbackSince,
  parseWorkflowTaskFailureCheckpoints,
  serializedCheckpoints,
  serializedWorkflowTaskFailureCheckpoints,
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
  temporalNamespacesForMonitoring,
  type TemporalNamespace,
} from "#shared/infra/temporal-namespace.ts";

const HEARTBEAT_INTERVAL_MS = 10_000;

function checkpointForPolling(
  checkpoint: WorkflowFailureWatchCheckpoints[TemporalNamespace],
): WorkflowFailureWatchCheckpoint | undefined {
  if (checkpoint === undefined) return undefined;
  return "closeTime" in checkpoint
    ? { detailedAlertsConsumed: 0, cursor: checkpoint }
    : checkpoint;
}

type RunPollWorkflowFailuresInput = {
  readonly checkpoints: WorkflowFailureWatchCheckpoints;
  readonly workflowTaskCheckpoints: WorkflowTaskFailureCheckpoints;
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
    lookbackSince,
    onCheckpoint,
    onWorkflowTaskCheckpoint,
  } = input;
  const poster: AlertPoster = createAlertmanagerPoster(
    requiredEnv("ALERTMANAGER_URL"),
  );
  const namespaces = temporalNamespacesForMonitoring(
    parseTemporalNamespace(Bun.env["TEMPORAL_NAMESPACE"]),
  );
  const aggregate: PollWorkflowFailuresResult = {
    scanned: 0,
    alerted: 0,
    errored: 0,
    overflowed: false,
  };
  let workflowTaskReported = 0;
  for (const namespace of namespaces) {
    const client = await createTemporalVisibilityClient(namespace);
    const checkpoint = checkpointForPolling(checkpoints[namespace]);
    const result = await pollWorkflowFailuresOnce(client, poster, {
      namespace,
      now: new Date(),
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
      ...(checkpoint === undefined ? {} : { checkpoint }),
    });
    aggregate.scanned += result.scanned;
    aggregate.alerted += result.alerted;
    aggregate.errored += result.errored;
    aggregate.overflowed ||= result.overflowed;

    const taskCheckpoint = workflowTaskCheckpoints[namespace];
    await pollWorkflowTaskFailuresOnce(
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
        ...(taskCheckpoint === undefined ? {} : { checkpoint: taskCheckpoint }),
      },
    );
  }
  if (workflowTaskReported > 0) {
    await Sentry.flush(2000);
  }
  return aggregate;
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
    sendHeartbeat();
    const heartbeat = setInterval(sendHeartbeat, HEARTBEAT_INTERVAL_MS);
    try {
      return await runPollWorkflowFailuresImpl({
        checkpoints,
        workflowTaskCheckpoints,
        lookbackSince,
        onCheckpoint: (namespace, nextCheckpoint) => {
          checkpoints[namespace] = nextCheckpoint;
          lookbackSince = nextCheckpoint.cursor?.lookbackSince ?? lookbackSince;
          sendHeartbeat();
        },
        onWorkflowTaskCheckpoint: (namespace, nextCheckpoint) => {
          workflowTaskCheckpoints[namespace] = nextCheckpoint;
          sendHeartbeat();
        },
      });
    } finally {
      clearInterval(heartbeat);
    }
  },
};
