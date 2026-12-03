import {
  ActivityCancellationType,
  continueAsNew,
  executeChild,
  proxyActivities,
  patched,
  sleep,
} from "@temporalio/workflow";
import type {
  MovieNetworkActivitiesV4,
  MovieFileActivitiesV4,
} from "@shepherdjerred/media/movie-lifecycle";
import type { MediaWorkflowResult } from "@shepherdjerred/media/automation";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import {
  finishMovieOperationV4 as finish,
  recoverableMovieOperationV4 as recoverable,
} from "./lifecycle.ts";
import { rollbackFailedMoviePublicationV4 } from "./rollback.ts";
import {
  publishWithFreshUpgradeProof,
  movieFileCheckpoint,
  upgradeProofPending,
  upgradeOverlapStagingOption,
  verifyBeforeReplacement,
  verifyCanonicalAndRetireAlias,
} from "#workflows/media/acquisition/overlap.ts";

type Coordinator = Parameters<
  MovieNetworkActivitiesV4["reconcileMovieIntentV4"]
>[0];
type Attempt = Parameters<MovieNetworkActivitiesV4["submitMovieTorrentV4"]>[0];
const network = proxyActivities<MovieNetworkActivitiesV4>({
  taskQueue: TASK_QUEUES.MEDIA_NETWORK,
  scheduleToStartTimeout: "30 seconds",
  startToCloseTimeout: "2 minutes",
  scheduleToCloseTimeout: "3 minutes",
  cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
  retry: { maximumAttempts: 2, initialInterval: "2 seconds" },
});
const writes = proxyActivities<
  Pick<MovieNetworkActivitiesV4, "submitMovieTorrentV4">
>({
  taskQueue: TASK_QUEUES.MEDIA_NETWORK,
  scheduleToStartTimeout: "30 seconds",
  startToCloseTimeout: "2 minutes",
  scheduleToCloseTimeout: "3 minutes",
  cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
  retry: { maximumAttempts: 1 },
});
const files = proxyActivities<MovieFileActivitiesV4>({
  taskQueue: TASK_QUEUES.MEDIA_FILES,
  scheduleToStartTimeout: "30 seconds",
  startToCloseTimeout: "2 minutes",
  scheduleToCloseTimeout: "3 minutes",
  heartbeatTimeout: "30 seconds",
  cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
  retry: { maximumAttempts: 2, initialInterval: "2 seconds" },
});

/** Additive scoped history; old unscoped coordinators keep their original entry points. */
export function reconcileMovieEditionV4Workflow(
  raw: Coordinator,
): Promise<MediaWorkflowResult> {
  const input: Coordinator = {
    schemaVersion: raw.schemaVersion,
    operationId: raw.operationId,
    mediaId: raw.mediaId,
    scope: raw.scope,
    generation: raw.generation,
    ...(raw.providerSearchProgress === undefined
      ? {}
      : { providerSearchProgress: raw.providerSearchProgress }),
  };
  return recoverable(input.operationId, async () => {
    const result = await network.reconcileMovieIntentV4(input);
    if (
      result.status === "waiting" &&
      result.reason === "provider_deferred" &&
      patched("movie-provider-admission-deferral-v1")
    ) {
      const delay = result.retryAfterSeconds;
      if (delay === undefined || !Number.isSafeInteger(delay) || delay <= 0)
        throw new Error("Provider admission deferral lost its retry deadline");
      const progress = patched("movie-provider-search-progress-v1")
        ? result.providerSearchProgress
        : undefined;
      await sleep(delay * 1000);
      return continueAsNew<typeof reconcileMovieEditionV4Workflow>({
        ...input,
        ...(progress === undefined ? {} : { providerSearchProgress: progress }),
      });
    }
    if (result.status !== "acquire")
      return finish(input.operationId, {
        status: result.status === "available" ? "completed" : result.status,
        ...(result.reason === null ? {} : { reason: result.reason }),
      });
    if (result.attemptId === null)
      throw new Error("Movie acquisition omitted its actual attempt");
    return executeChild(acquireMovieEditionV4Workflow, {
      workflowId: `media-acquire-${result.attemptId}`,
      args: [
        {
          schemaVersion: 4,
          operationId: input.operationId,
          attemptId: result.attemptId,
          scope: input.scope,
        },
      ],
    });
  });
}

export function acquireMovieEditionV4Workflow(
  raw: Attempt & { submitted?: boolean },
): Promise<MediaWorkflowResult> {
  const input: Attempt = {
    schemaVersion: raw.schemaVersion,
    operationId: raw.operationId,
    attemptId: raw.attemptId,
    scope: raw.scope,
  };
  return recoverable(input.operationId, () =>
    acquire(input, raw.submitted === true),
  );
}

async function acquire(
  input: Attempt,
  submitted: boolean,
): Promise<MediaWorkflowResult> {
  if (!submitted) {
    const submission = await writes.submitMovieTorrentV4(input);
    if (submission.status === "waiting") {
      await sleep("1 minute");
      return continueAsNew<typeof acquireMovieEditionV4Workflow>(input);
    }
    if (submission.status !== "submitted")
      return finish(input.operationId, {
        status: submission.status,
        ...(submission.reason === null ? {} : { reason: submission.reason }),
      });
  }
  return awaitDownload(input);
}

async function awaitDownload(input: Attempt): Promise<MediaWorkflowResult> {
  for (let poll = 0; poll < 100; poll++) {
    const observed = await network.observeMovieAcquisitionV4(input);
    if (
      observed.status === "ready" &&
      observed.reason === "resume_movie_rollback" &&
      patched("movie-publication-rollback-v1")
    )
      return rollbackFailedMoviePublicationV4(
        input,
        "movie_plex_publication_rolled_back",
      );
    if (observed.status === "ready")
      return observed.reason === "resume_committed_publication"
        ? publishPlex(input, observed.upgradeOverlap === true)
        : publishFiles(input);
    if (observed.status !== "downloading")
      return finish(input.operationId, {
        status: observed.status,
        ...(observed.reason === null ? {} : { reason: observed.reason }),
      });
    await sleep("1 minute");
  }
  return continueAsNew<typeof acquireMovieEditionV4Workflow>({
    ...input,
    submitted: true,
  });
}

async function publishFiles(input: Attempt): Promise<MediaWorkflowResult> {
  const stagingOption = upgradeOverlapStagingOption();
  const staged = await files.inspectAndStageMovieV4({
    ...input,
    ...stagingOption,
  });
  if (staged.status !== "staged") {
    if (movieFileCheckpoint(staged.reason))
      return continueAfterFileCheckpoint(input);
    return finish(input.operationId, {
      status: "blocked",
      reason: staged.reason ?? "movie_staging_protected",
    });
  }
  const upgrade =
    staged.upgradeOverlap === true
      ? { ...input, kind: "movie" as const }
      : undefined;
  if (upgrade !== undefined) {
    if (stagingOption.verifyUpgradeBeforeReplaceV1 !== true)
      throw new Error(
        "Staged movie upgrade requires its overlap workflow protocol",
      );
    const verification = await verifyBeforeReplacement(upgrade);
    if (verification.status !== "verified")
      return finishOrAwaitUpgradeProof(input, verification);
  }
  if (patched("movie-publication-preparation-v1")) {
    const prepared = await publishWithFreshUpgradeProof(upgrade, () =>
      files.prepareMoviePublicationV4(input),
    );
    if (prepared.status !== "prepared")
      return finishOrAwaitUpgradeProof(input, {
        status: "blocked",
        reason: prepared.reason ?? "movie_publication_preparation_protected",
      });
  }
  const published = await publishWithFreshUpgradeProof(upgrade, () =>
    files.promoteMovieFilesV4(input),
  );
  if (published.status !== "published")
    return finishOrAwaitUpgradeProof(input, {
      status: "blocked",
      reason: published.reason ?? "movie_publication_protected",
    });
  return publishPlex(input, staged.upgradeOverlap === true);
}

function continueAfterFileCheckpoint(input: Attempt) {
  return continueAsNew<typeof acquireMovieEditionV4Workflow>({
    ...input,
    submitted: true,
  });
}

async function continueAfterProofWait(input: Attempt) {
  await sleep("1 minute");
  return continueAfterFileCheckpoint(input);
}

function finishOrAwaitUpgradeProof(
  input: Attempt,
  result: MediaWorkflowResult,
) {
  if (movieFileCheckpoint(result.reason))
    return continueAfterFileCheckpoint(input);
  return upgradeProofPending(result.reason)
    ? continueAfterProofWait(input)
    : finish(input.operationId, result);
}

async function publishPlex(
  input: Attempt,
  upgradeOverlap: boolean,
): Promise<MediaWorkflowResult> {
  if (upgradeOverlap) {
    const canonical = await verifyCanonicalAndRetireAlias({
      ...input,
      kind: "movie",
    });
    if (canonical.status === "blocked")
      return finishOrAwaitUpgradeProof(input, canonical);
  }
  const rollback = patched("movie-publication-rollback-v1");
  for (let poll = 0; poll < 30; poll++) {
    const published = rollback
      ? await network.publishMovieWithRollbackV4(input)
      : await network.publishMovieToPlexV4(input);
    if (published.status === "available") {
      await network.finalizeMovieAcquisitionV4(input);
      return finish(input.operationId, { status: "completed" });
    }
    if (published.status !== "waiting") {
      if (rollback)
        return rollbackFailedMoviePublicationV4(
          input,
          published.reason ?? "movie_plex_publication_protected",
        );
      return finish(input.operationId, {
        status: "blocked",
        reason: published.reason ?? "movie_plex_publication_protected",
      });
    }
    await sleep("1 minute");
  }
  if (rollback)
    return rollbackFailedMoviePublicationV4(
      input,
      "movie_plex_publication_unverified",
    );
  return continueAsNew<typeof acquireMovieEditionV4Workflow>({
    ...input,
    submitted: true,
  });
}
