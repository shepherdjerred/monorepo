import {
  condition,
  continueAsNew,
  deprecatePatch,
  patched,
  getExternalWorkflowHandle,
  isCancellation,
  setHandler,
  sleep,
  startChild,
  workflowInfo,
} from "@temporalio/workflow";
import { WorkflowExecutionAlreadyStartedError } from "@temporalio/common";
import {
  ScoutBackgroundJobInputSchema,
  ScoutDetachedWorkInputSchema,
  ScoutIngestionReconciliationInputSchema,
  ScoutInitialHistoryInputSchema,
  ScoutExploreHistoryInputSchema,
  ScoutExploreTimelineInputSchema,
  type ScoutBackgroundJobInput,
  type ScoutDetachedWorkInput,
  type ScoutIngestionReconciliationInput,
  type ScoutInitialHistoryInput,
  type ScoutExploreHistoryInput,
  type ScoutExploreHistoryResult,
  type ScoutExploreTimelineInput,
  type ScoutExploreTimelineResult,
  type ScoutWorkflowStatus,
} from "#src/contracts.ts";
import { backgroundActivities } from "./activity-options.ts";
import { lakeActivities } from "./activity-options.ts";
import {
  scoutInitialHistoryWorkflowId,
  scoutDetachedWorkWorkflowId,
  scoutInteractiveWorkflowId,
  scoutTaskQueues,
} from "#src/identifiers.ts";
import { requestInitialHistoryRunSignal } from "#src/signals.ts";
import { scoutInteractiveRunWorkflow } from "./interactive.ts";
import { setWorkflowPhase } from "#src/workflow-ui-interceptor.ts";

export async function scoutInitialHistoryWorkflow(
  rawInput: ScoutInitialHistoryInput,
): Promise<never> {
  let input = ScoutInitialHistoryInputSchema.parse(rawInput);
  let runRequested = input.runOnStart ?? true;
  let requestSequence = 0;
  setHandler(requestInitialHistoryRunSignal, () => {
    requestSequence += 1;
    runRequested = true;
  });
  const activities = backgroundActivities(input.stage);
  for (;;) {
    setWorkflowPhase("**Phase:** waiting for an initial-history request");
    await condition(() => runRequested);
    runRequested = false;
    const requestSequenceAtStart = requestSequence;
    setWorkflowPhase("**Phase:** fetching the next initial-history page");
    const page = await fetchHistoryPage(
      activities.fetchInitialHistoryPage,
      input,
    );
    if (page === undefined) continue;
    if (page.nextAttemptAt !== undefined) {
      setWorkflowPhase(
        "**Phase:** waiting for the history provider retry window",
      );
      await sleepUntil(page.nextAttemptAt);
      runRequested = true;
      continue;
    }
    if (page.nextAction === "fold-lake") {
      setWorkflowPhase("**Phase:** folding report-lake data");
      await lakeActivities(input.stage).runReportLakeJob({
        stage: input.stage,
        kind: "fold",
      });
    }
    const next = nextHistoryInput(input, page);
    input = next.input;
    // Retired gate: the marker still records here so a rollback replays.
    deprecatePatch("scout-initial-history-preserve-pending-request-v1");
    runRequested = requestSequence !== requestSequenceAtStart || !next.complete;
    if (
      next.input.pagesInCurrentRun >= 100 ||
      workflowInfo().continueAsNewSuggested
    ) {
      await continueAsNew<typeof scoutInitialHistoryWorkflow>({
        ...input,
        runOnStart: runRequested,
        pagesInCurrentRun: 0,
      });
    }
  }
}

export async function scoutExploreHistoryWorkflow(
  rawInput: ScoutExploreHistoryInput,
): Promise<ScoutExploreHistoryResult> {
  const input = ScoutExploreHistoryInputSchema.parse(rawInput);
  const matchType = input.matchType ?? "ranked";
  setWorkflowPhase(`**Phase:** importing recent ${matchType} match history`);
  const result = await backgroundActivities(input.stage).importExploreHistory(
    input,
  );
  if (result.ingested > 0) {
    setWorkflowPhase(
      "**Phase:** folding imported matches into the report lake",
    );
    await lakeActivities(input.stage).runReportLakeJob({
      stage: input.stage,
      kind: "fold",
    });
  }
  setWorkflowPhase(`**Phase:** recent ${matchType} history is ready`);
  return result;
}

export async function scoutExploreTimelineWorkflow(
  rawInput: ScoutExploreTimelineInput,
): Promise<ScoutExploreTimelineResult> {
  const input = ScoutExploreTimelineInputSchema.parse(rawInput);
  setWorkflowPhase("**Phase:** importing requested match timelines");
  const result = await backgroundActivities(input.stage).importExploreTimelines(
    input,
  );
  if (result.ingested > 0) {
    setWorkflowPhase(
      "**Phase:** folding imported timelines into the report lake",
    );
    await lakeActivities(input.stage).runReportLakeJob({
      stage: input.stage,
      kind: "fold",
    });
  }
  setWorkflowPhase("**Phase:** requested timelines are ready");
  return result;
}

async function fetchHistoryPage(
  fetchPage: (input: ScoutInitialHistoryInput) => Promise<InitialHistoryPage>,
  input: ScoutInitialHistoryInput,
): Promise<InitialHistoryPage | undefined> {
  try {
    return await fetchPage(input);
  } catch (error: unknown) {
    if (isCancellation(error)) throw error;
    return undefined;
  }
}

type InitialHistoryPage = Awaited<
  ReturnType<ReturnType<typeof backgroundActivities>["fetchInitialHistoryPage"]>
>;

async function sleepUntil(nextAttemptAt: string): Promise<void> {
  const delayMs = Math.max(0, new Date(nextAttemptAt).getTime() - Date.now());
  if (delayMs > 0) await sleep(delayMs);
}

function nextHistoryInput(
  input: ScoutInitialHistoryInput,
  page: InitialHistoryPage,
): { readonly input: ScoutInitialHistoryInput; readonly complete: boolean } {
  const pagesProcessed = input.pagesProcessed + 1;
  const pagesInCurrentRun = input.pagesInCurrentRun + 1;
  if (page.complete) {
    return {
      input: {
        stage: input.stage,
        puuid: input.puuid,
        pagesProcessed,
        pagesInCurrentRun,
      },
      complete: true,
    };
  }
  if (page.nextCursor === undefined) {
    throw new Error("An incomplete initial-history page must return a cursor");
  }
  return {
    input: {
      stage: input.stage,
      puuid: input.puuid,
      cursor: page.nextCursor,
      pagesProcessed,
      pagesInCurrentRun,
    },
    complete: false,
  };
}

export async function scoutIngestionReconciliationWorkflow(
  rawInput: ScoutIngestionReconciliationInput,
): Promise<ScoutWorkflowStatus> {
  const raw: unknown = rawInput;
  const input = ScoutIngestionReconciliationInputSchema.parse(raw);
  setWorkflowPhase("**Phase:** reconciling ingestion state");
  const reconciliation = await backgroundActivities(
    input.stage,
  ).reconcileIngestion(input);
  await startInitialHistoryChildren(
    input.stage,
    reconciliation.initialHistoryPuuids,
  );
  await startDetachedChildren(input.stage, reconciliation.detachedWorks);
  await startInteractiveChildren(input.stage, reconciliation.interactiveRuns);
  // Old Activity results contain neither field, so replay issues no new
  // commands. New producers remain disabled until every routed bundle knows
  // these types and the gateway Activity queue is ready.
  for (const operationId of reconciliation.customOperations ?? []) {
    try {
      await startChild(scoutCustomOperationWorkflow, {
        workflowId: scoutCustomOperationWorkflowId(input.stage, operationId),
        workflowIdReusePolicy: "ALLOW_DUPLICATE_FAILED_ONLY",
        taskQueue: scoutTaskQueues(input.stage).workflow,
        parentClosePolicy: "ABANDON",
        args: [{ stage: input.stage, operationId }],
      });
    } catch (error) {
      if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
    }
  }
  for (const publication of reconciliation.customPublications ?? []) {
    try {
      await startChild(scoutCustomPublicationWorkflow, {
        workflowId: scoutCustomPublicationWorkflowId(
          input.stage,
          publication.nightId,
          publication.revision,
        ),
        workflowIdReusePolicy: "ALLOW_DUPLICATE_FAILED_ONLY",
        taskQueue: scoutTaskQueues(input.stage).workflow,
        parentClosePolicy: "ABANDON",
        args: [{ stage: input.stage, ...publication }],
      });
    } catch (error) {
      if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
    }
  }
  // A command added after the existing ones: an execution that began before
  // this deploy replays without it.
  if (patched("scout-coach-review-reconcile-v1")) {
    await backgroundActivities(input.stage).reconcileCoachReviews(input);
  }
  setWorkflowPhase("**Phase:** ingestion reconciliation complete");
  return "completed";
}

async function startInitialHistoryChildren(
  stage: ScoutInitialHistoryInput["stage"],
  puuids: readonly string[],
): Promise<void> {
  for (const puuid of puuids) {
    try {
      await startChild(scoutInitialHistoryWorkflow, {
        workflowId: scoutInitialHistoryWorkflowId(stage, puuid),
        workflowIdReusePolicy: "ALLOW_DUPLICATE_FAILED_ONLY",
        taskQueue: scoutTaskQueues(stage).workflow,
        parentClosePolicy: "ABANDON",
        args: [{ stage, puuid, pagesProcessed: 0, pagesInCurrentRun: 0 }],
      });
    } catch (error) {
      if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
      await getExternalWorkflowHandle(
        scoutInitialHistoryWorkflowId(stage, puuid),
      ).signal(requestInitialHistoryRunSignal);
    }
  }
}

async function startDetachedChildren(
  stage: ScoutDetachedWorkInput["stage"],
  works: readonly DetachedWork[],
): Promise<void> {
  for (const work of works) {
    try {
      await startChild(scoutDetachedWorkWorkflow, {
        workflowId: scoutDetachedWorkWorkflowId(stage, work.kind, work.workId),
        workflowIdReusePolicy: "ALLOW_DUPLICATE_FAILED_ONLY",
        taskQueue: scoutTaskQueues(stage).workflow,
        parentClosePolicy: "ABANDON",
        args: [{ stage, kind: work.kind, workId: work.workId }],
      });
    } catch (error) {
      if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
    }
  }
}

async function startInteractiveChildren(
  stage: ScoutIngestionReconciliationInput["stage"],
  runs: readonly InteractiveRun[],
): Promise<void> {
  for (const run of runs) {
    try {
      await startChild(scoutInteractiveRunWorkflow, {
        workflowId: scoutInteractiveWorkflowId(
          stage,
          run.kind,
          run.databaseRunId,
        ),
        workflowIdReusePolicy: "ALLOW_DUPLICATE_FAILED_ONLY",
        taskQueue: scoutTaskQueues(stage).workflow,
        parentClosePolicy: "ABANDON",
        args: [{ stage, ...run }],
      });
    } catch (error) {
      if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
    }
  }
}

type InteractiveRun = {
  readonly kind: "explore" | "report-ai";
  readonly databaseRunId: string;
};

type DetachedWork = {
  readonly kind: ScoutDetachedWorkInput["kind"];
  readonly workId: string;
};

export async function scoutBackgroundJobWorkflow(
  rawInput: ScoutBackgroundJobInput,
): Promise<ScoutWorkflowStatus> {
  const raw: unknown = rawInput;
  const input = ScoutBackgroundJobInputSchema.parse(raw);
  setWorkflowPhase("**Phase:** running background work");
  await backgroundActivities(input.stage).runBackgroundJob(input);
  return "completed";
}

export async function scoutDetachedWorkWorkflow(
  rawInput: ScoutDetachedWorkInput,
): Promise<ScoutWorkflowStatus> {
  const raw: unknown = rawInput;
  const input = ScoutDetachedWorkInputSchema.parse(raw);
  setWorkflowPhase("**Phase:** running detached work");
  await backgroundActivities(input.stage).runDetachedBackgroundWork(input);
  return "completed";
}
import {
  scoutCustomOperationWorkflow,
  scoutCustomPublicationWorkflow,
} from "./customs.ts";
import {
  scoutCustomOperationWorkflowId,
  scoutCustomPublicationWorkflowId,
} from "#src/customs-contracts.ts";
