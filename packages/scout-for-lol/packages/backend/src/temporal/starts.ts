import {
  WorkflowExecutionAlreadyStartedError,
  WorkflowIdConflictPolicy,
  WorkflowIdReusePolicy,
  type WorkflowHandle,
  type WorkflowStartOptions,
} from "@temporalio/client";
import type { Client } from "@temporalio/client";
import type { LeaguePuuid } from "@scout-for-lol/domain/identity/league-account.ts";
import type { scoutExploreHistoryWorkflow } from "@scout-for-lol/temporal/workflows";
import type { scoutExploreTimelineWorkflow } from "@scout-for-lol/temporal/workflows";
import {
  SCOUT_WORKFLOW_NAMES,
  ScoutChampionMasteryRefreshInputSchema,
  scoutChampionMasteryRefreshWorkflowId,
  scoutIngestionReconciliationGatewayReadyWorkflowId,
  scoutExploreHistoryWorkflowId,
  scoutExploreTimelineWorkflowId,
  scoutInteractiveWorkflowId,
  scoutReportScheduleReconcilerWorkflowId,
  scoutHallBaselineWorkflowId,
  scoutChallengeRunRecomputeWorkflowId,
  scoutDuelSeriesWorkflowId,
  scoutCoachReviewWorkflowId,
  scoutTaskQueues,
  type ScoutChampionMasteryRefreshInput,
  type ScoutIngestionReconciliationInput,
  type ScoutExploreHistoryInput,
  type ScoutExploreTimelineInput,
  type ScoutInteractiveRunInput,
  type ScoutReportRunInput,
  type ScoutStage,
  type ScoutHallBaselineInput,
  type ScoutChallengeRunRecomputeInput,
  type ScoutDuelSeriesInput,
  type ScoutCoachReviewInput,
} from "@scout-for-lol/temporal";
import { duelSeriesChangedSignal } from "@scout-for-lol/temporal/signals";
import { reconcileReportSchedulesSignal } from "@scout-for-lol/temporal/signals";
import {
  buildTemporalExecutionStartMetadata,
  ExecutionMetadataSchema,
  type ExecutionTrigger,
} from "@scout-for-lol/temporal/execution-metadata";
import configuration from "#src/configuration.ts";
import { createLogger } from "#src/logger.ts";
import { currentScoutTemporalSupervisor } from "./runtime.ts";

const logger = createLogger("temporal-starts");

const IDEMPOTENT_START_POLICIES = {
  workflowIdReusePolicy: WorkflowIdReusePolicy.REJECT_DUPLICATE,
  workflowIdConflictPolicy: WorkflowIdConflictPolicy.USE_EXISTING,
} as const;

const RESTART_FAILED_START_POLICIES = {
  workflowIdReusePolicy: WorkflowIdReusePolicy.ALLOW_DUPLICATE_FAILED_ONLY,
  workflowIdConflictPolicy: WorkflowIdConflictPolicy.USE_EXISTING,
} as const;

const RESTART_CLOSED_START_POLICIES = {
  workflowIdReusePolicy: WorkflowIdReusePolicy.ALLOW_DUPLICATE,
  workflowIdConflictPolicy: WorkflowIdConflictPolicy.USE_EXISTING,
} as const;

/**
 * Join the execution already identified by a deterministic Workflow ID even
 * after it has closed. `USE_EXISTING` only joins an open execution; with
 * `REJECT_DUPLICATE`, Temporal reports a closed execution as already started.
 * The caller still wants that execution's durable result, not a fresh run.
 */
export async function startOrReuseWorkflow<T>(
  start: () => Promise<T>,
  existing: () => T,
): Promise<T> {
  try {
    return await start();
  } catch (error: unknown) {
    if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
    return existing();
  }
}

function startMetadata(
  stage: ScoutStage,
  trigger: ExecutionTrigger,
  summary: string,
  description: string,
) {
  return buildTemporalExecutionStartMetadata({
    metadata: ExecutionMetadataSchema.parse({
      Environment: stage,
      Domain: "scout",
      Trigger: trigger,
      ReleaseCommit: configuration.gitSha,
    }),
    summary,
    description,
  });
}

export async function startScoutExploreHistory(
  client: Client,
  input: ScoutExploreHistoryInput,
): Promise<WorkflowHandle<typeof scoutExploreHistoryWorkflow>> {
  const workflowId = scoutExploreHistoryWorkflowId(
    input.stage,
    input.puuid,
    input.acquisitionBucket,
    input.matchType,
  );
  return await startOrReuseWorkflow<
    WorkflowHandle<typeof scoutExploreHistoryWorkflow>
  >(
    async () =>
      await client.workflow.start(SCOUT_WORKFLOW_NAMES.exploreHistory, {
        ...IDEMPOTENT_START_POLICIES,
        workflowId,
        taskQueue: scoutTaskQueues(input.stage).workflow,
        args: [input],
        ...startMetadata(
          input.stage,
          "api",
          `Import ${input.matchType ?? "ranked"} history for Explore`,
          "Fetches recent matches on demand, stores them permanently, and folds them into Scout's report lake.",
        ),
      }),
    () =>
      client.workflow.getHandle<typeof scoutExploreHistoryWorkflow>(workflowId),
  );
}

export async function startScoutExploreTimeline(
  client: Client,
  input: ScoutExploreTimelineInput,
): Promise<WorkflowHandle<typeof scoutExploreTimelineWorkflow>> {
  const workflowId = scoutExploreTimelineWorkflowId(
    input.stage,
    input.matchIds,
    input.acquisitionBucket,
  );
  return await startOrReuseWorkflow<
    WorkflowHandle<typeof scoutExploreTimelineWorkflow>
  >(
    async () =>
      await client.workflow.start(SCOUT_WORKFLOW_NAMES.exploreTimeline, {
        ...IDEMPOTENT_START_POLICIES,
        workflowId,
        taskQueue: scoutTaskQueues(input.stage).workflow,
        args: [input],
        ...startMetadata(
          input.stage,
          "api",
          "Import timelines for Explore",
          "Fetches selected match timelines on demand, stores them permanently, and folds them into Scout's report lake.",
        ),
      }),
    () =>
      client.workflow.getHandle<typeof scoutExploreTimelineWorkflow>(
        workflowId,
      ),
  );
}

/**
 * Start a deduplicated background refresh of a stale or missing champion
 * mastery snapshot. Keying the Workflow ID by the observed `fetchedAt`
 * timestamp means a later stale version gets a new ID once refreshed, while
 * `ALLOW_DUPLICATE_FAILED_ONLY` retries a failed refresh on the next visit.
 */
export async function startScoutChampionMasteryRefresh(
  client: ScoutWorkflowStarter,
  input: ScoutChampionMasteryRefreshInput,
  fetchedAt: Date | undefined,
): Promise<void> {
  const workflowId = scoutChampionMasteryRefreshWorkflowId(
    input.stage,
    input.puuid,
    fetchedAt?.getTime(),
  );
  try {
    await client.workflow.start(SCOUT_WORKFLOW_NAMES.championMasteryRefresh, {
      ...RESTART_FAILED_START_POLICIES,
      workflowId,
      taskQueue: scoutTaskQueues(input.stage).workflow,
      args: [input],
      ...startMetadata(
        input.stage,
        "api",
        "Refresh champion mastery snapshot",
        "Refreshes one stale or missing champion mastery snapshot from Riot.",
      ),
    });
  } catch (error: unknown) {
    if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
    logger.debug("Champion mastery refresh already exists for snapshot", {
      workflowId,
    });
  }
}

export async function enqueueChampionMasteryRefresh(input: {
  puuid: LeaguePuuid;
  region: string;
  fetchedAt: Date | undefined;
}): Promise<void> {
  const parsed = ScoutChampionMasteryRefreshInputSchema.parse({
    stage: configuration.environment,
    puuid: input.puuid,
    region: input.region,
  });
  const supervisor = currentScoutTemporalSupervisor();
  if (supervisor === undefined) {
    logger.warn(
      "Skipping champion mastery refresh while Temporal supervisor is unavailable",
      { puuid: parsed.puuid },
    );
    return;
  }
  try {
    await startScoutChampionMasteryRefresh(
      supervisor.client(),
      parsed,
      input.fetchedAt,
    );
  } catch (error) {
    logger.warn("Champion mastery refresh start was not accepted", {
      puuid: parsed.puuid,
      error,
    });
  }
}

/**
 * The slice of `Client` the gateway-ready start needs. Structural so a test
 * can pass a plain object; the real Client satisfies it.
 */
export type ScoutWorkflowStarter = {
  readonly workflow: {
    readonly start: (
      workflowType: string,
      options: WorkflowStartOptions,
    ) => Promise<unknown>;
  };
};

export async function startScoutGatewayReadyIngestionReconciliation(
  client: ScoutWorkflowStarter,
  stage: ScoutStage,
): Promise<void> {
  const input: ScoutIngestionReconciliationInput = {
    stage,
    trigger: "gateway-ready",
  };
  const workflowId = scoutIngestionReconciliationGatewayReadyWorkflowId(stage);
  try {
    await client.workflow.start(SCOUT_WORKFLOW_NAMES.ingestionReconciliation, {
      // A completed run from an earlier boot must not block this one, and the
      // one-minute schedule or a concurrent boot may already have a run going
      // — reuse that run rather than failing the boot path.
      ...RESTART_CLOSED_START_POLICIES,
      workflowId,
      taskQueue: scoutTaskQueues(stage).workflow,
      args: [input],
      ...startMetadata(
        stage,
        "api",
        "Reconcile Scout ingestion on gateway ready",
        "Runs one ingestion reconciliation as soon as the Discord gateway is ready.",
      ),
    });
  } catch (error: unknown) {
    // USE_EXISTING absorbs a running duplicate on servers that support
    // conflict policies; a server without them answers already-started, which
    // means the same thing here: a reconciliation run is already going.
    if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
    logger.debug("Gateway-ready ingestion reconciliation is already running", {
      workflowId,
    });
  }
}

export async function startScoutInteractiveRun(
  client: Client,
  input: ScoutInteractiveRunInput,
): Promise<WorkflowHandle> {
  return await client.workflow.start(SCOUT_WORKFLOW_NAMES.interactiveRun, {
    ...IDEMPOTENT_START_POLICIES,
    workflowId: scoutInteractiveWorkflowId(
      input.stage,
      input.kind,
      input.databaseRunId,
    ),
    taskQueue: scoutTaskQueues(input.stage).workflow,
    args: [input],
    ...startMetadata(
      input.stage,
      "api",
      "Run interactive Scout analysis",
      "Coordinates one user-requested durable Scout analysis.",
    ),
  });
}

export async function startScoutManualReport(
  client: Client,
  input: ScoutReportRunInput & { runId: string; source: "manual" },
): Promise<WorkflowHandle> {
  return await client.workflow.start(SCOUT_WORKFLOW_NAMES.reportRun, {
    ...IDEMPOTENT_START_POLICIES,
    workflowId: scoutInteractiveWorkflowId(
      input.stage,
      "manual-report",
      input.runId,
    ),
    taskQueue: scoutTaskQueues(input.stage).workflow,
    args: [input],
    ...startMetadata(
      input.stage,
      "operator",
      "Run Scout report",
      "Generates one manually requested Scout report.",
    ),
  });
}

export async function signalScoutReportReconciliation(
  client: Client,
  stage: ScoutStage,
): Promise<WorkflowHandle> {
  return await client.workflow.signalWithStart(
    SCOUT_WORKFLOW_NAMES.reportScheduleReconciler,
    {
      ...RESTART_CLOSED_START_POLICIES,
      workflowId: scoutReportScheduleReconcilerWorkflowId(stage),
      taskQueue: scoutTaskQueues(stage).workflow,
      args: [{ stage }],
      signal: reconcileReportSchedulesSignal,
      signalArgs: [],
      ...startMetadata(
        stage,
        "workflow",
        "Reconcile Scout report schedules",
        "Reconciles database-owned Scout report schedules with Temporal.",
      ),
    },
  );
}

export async function startScoutHallBaseline(
  client: Client,
  input: ScoutHallBaselineInput,
): Promise<WorkflowHandle> {
  return await client.workflow.start(SCOUT_WORKFLOW_NAMES.hallBaseline, {
    ...RESTART_FAILED_START_POLICIES,
    workflowId: scoutHallBaselineWorkflowId(
      input.stage,
      input.guildId,
      input.revision,
    ),
    taskQueue: scoutTaskQueues(input.stage).workflow,
    args: [input],
    ...startMetadata(
      input.stage,
      "api",
      "Build Scout Hall of Fame baseline",
      "Builds every requested Hall record from eligible Scout-known match evidence.",
    ),
  });
}

export async function startScoutChallengeRunRecompute(
  client: Client,
  input: ScoutChallengeRunRecomputeInput,
): Promise<WorkflowHandle> {
  return await client.workflow.start(
    SCOUT_WORKFLOW_NAMES.challengeRunRecompute,
    {
      ...RESTART_CLOSED_START_POLICIES,
      workflowId: scoutChallengeRunRecomputeWorkflowId(
        input.stage,
        input.runId,
        input.revision,
      ),
      taskQueue: scoutTaskQueues(input.stage).workflow,
      args: [input],
      ...startMetadata(
        input.stage,
        "api",
        "Recompute Scout challenge run",
        "Pages through Scout evidence and atomically replaces one challenge-run revision.",
      ),
    },
  );
}

/**
 * Start the post-game review for one owner and match. The ID is derived from
 * both, and a closed execution is joined rather than restarted: whichever of
 * the recording and the match evidence arrives second, and any retry, is one
 * review.
 */
export async function startScoutCoachReview(
  client: Client,
  input: ScoutCoachReviewInput,
): Promise<WorkflowHandle> {
  const workflowId = scoutCoachReviewWorkflowId(
    input.stage,
    input.ownerId,
    input.matchId,
  );
  return await startOrReuseWorkflow<WorkflowHandle>(
    async () =>
      await client.workflow.start(SCOUT_WORKFLOW_NAMES.coachReview, {
        ...RESTART_FAILED_START_POLICIES,
        workflowId,
        taskQueue: scoutTaskQueues(input.stage).workflow,
        args: [input],
        ...startMetadata(
          input.stage,
          "api",
          "Review a recorded Scout game",
          "Starts one Explore turn once the game's recording and match evidence exist.",
        ),
      }),
    () => client.workflow.getHandle(workflowId),
  );
}

export async function startScoutDuelSeries(
  client: Client,
  input: ScoutDuelSeriesInput,
): Promise<WorkflowHandle> {
  return await client.workflow.start(SCOUT_WORKFLOW_NAMES.duelSeries, {
    ...RESTART_CLOSED_START_POLICIES,
    workflowId: scoutDuelSeriesWorkflowId(input.stage, input.seriesId),
    taskQueue: scoutTaskQueues(input.stage).workflow,
    args: [input],
    ...startMetadata(
      input.stage,
      "api",
      "Coordinate Scout duel series",
      "Owns readiness coordination and the durable series deadline.",
    ),
  });
}

export async function signalScoutDuelSeriesChanged(
  client: Client,
  input: ScoutDuelSeriesInput & { readonly requestId: string },
): Promise<WorkflowHandle> {
  return await client.workflow.signalWithStart(
    SCOUT_WORKFLOW_NAMES.duelSeries,
    {
      // Organizer replay decisions can arrive after the original deadline or
      // review workflow has closed. Reuse the stable series ID for an open run,
      // and begin a new run only when the prior execution is already closed.
      ...RESTART_CLOSED_START_POLICIES,
      workflowId: scoutDuelSeriesWorkflowId(input.stage, input.seriesId),
      taskQueue: scoutTaskQueues(input.stage).workflow,
      args: [input],
      signal: duelSeriesChangedSignal,
      signalArgs: [{ requestId: input.requestId }],
      ...startMetadata(
        input.stage,
        "api",
        "Update Scout duel series",
        "Reconciles an accepted or readiness change against the durable series deadline.",
      ),
    },
  );
}
