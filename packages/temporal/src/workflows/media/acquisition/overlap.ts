import {
  ActivityCancellationType,
  ActivityFailure,
  ApplicationFailure,
  CancellationScope,
  isCancellation,
  log,
  patched,
  proxyActivities,
  sleep,
} from "@temporalio/workflow";
import type {
  MediaFileActivities,
  MediaNetworkActivities,
} from "@shepherdjerred/media/automation";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const files = proxyActivities<
  Pick<
    MediaFileActivities,
    "exposeMediaUpgradeV1" | "abortMediaUpgradeV1" | "retireMediaUpgradeAliasV1"
  >
>({
  taskQueue: TASK_QUEUES.MEDIA_FILES,
  scheduleToStartTimeout: "30 seconds",
  startToCloseTimeout: "2 minutes",
  scheduleToCloseTimeout: "3 minutes",
  heartbeatTimeout: "30 seconds",
  cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
  retry: { maximumAttempts: 2, initialInterval: "2 seconds" },
});
const network = proxyActivities<
  Pick<MediaNetworkActivities, "verifyMediaUpgradeInPlexV1">
>({
  taskQueue: TASK_QUEUES.MEDIA_NETWORK,
  scheduleToStartTimeout: "30 seconds",
  startToCloseTimeout: "2 minutes",
  scheduleToCloseTimeout: "3 minutes",
  cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
  retry: { maximumAttempts: 2, initialInterval: "2 seconds" },
});

type UpgradeVerificationInput = Parameters<
  MediaNetworkActivities["verifyMediaUpgradeInPlexV1"]
>[0];
export type UpgradeIdentity = UpgradeVerificationInput & { phase?: never };
type BatchActivity =
  | MediaFileActivities["exposeMediaUpgradeV1"]
  | MediaFileActivities["abortMediaUpgradeV1"]
  | MediaFileActivities["retireMediaUpgradeAliasV1"];
type Verification = Awaited<
  ReturnType<MediaNetworkActivities["verifyMediaUpgradeInPlexV1"]>
>;
type PublicationResult = { status: string; reason?: string };

const OVERLAP_PATCH = "media-verify-upgrade-before-replace-v1";
const MOVIE_CHECKPOINT_PATCH = "movie-staging-checkpoint-v1";
const SCAN_PENDING = "upgrade_plex_unverified";
export const UPGRADE_PUBLICATION_PENDING =
  "upgrade_publication_reconciliation_pending";

export function upgradeProofPending(reason: string | undefined) {
  return (
    reason === SCAN_PENDING ||
    reason === UPGRADE_PUBLICATION_PENDING ||
    reason === "upgrade_overlap_verification_expired" ||
    reason === "upgrade_canonical_verification_expired"
  );
}

export function movieFileCheckpoint(reason: string | undefined) {
  return (
    reason === "movie_staging_checkpoint" && patched(MOVIE_CHECKPOINT_PATCH)
  );
}

export function upgradeOverlapStagingOption() {
  return patched(OVERLAP_PATCH)
    ? { verifyUpgradeBeforeReplaceV1: true as const }
    : {};
}

function invalidBatch() {
  return ApplicationFailure.nonRetryable(
    "Upgrade overlap returned a noncontiguous batch receipt",
    "MediaUpgradeOverlapProtocolError",
  );
}

async function runBatches(
  input: UpgradeIdentity,
  activity: BatchActivity,
  settledStatus: "exposed" | "aborted" | "retired",
) {
  for (let batchIndex = 0; batchIndex < 25; batchIndex++) {
    const result = await activity(
      input.kind === "movie"
        ? { ...input, batchIndex: 0 }
        : { ...input, batchIndex },
    );
    if (result.status === "protected" || result.status === "obsolete")
      return batchProtection(input, result);
    if (result.status !== settledStatus) throw invalidBatch();
    if (result.nextBatchIndex === null) return { status: "settled" as const };
    if (
      batchIndex === 24 ||
      input.kind === "movie" ||
      result.nextBatchIndex !== batchIndex + 1
    )
      throw invalidBatch();
  }
  throw invalidBatch();
}

function batchProtection(
  input: UpgradeIdentity,
  result: {
    status: "protected" | "obsolete";
    reason: string;
    checkpointed?: true;
  },
) {
  return input.kind === "movie" &&
    result.checkpointed === true &&
    patched(MOVIE_CHECKPOINT_PATCH)
    ? { ...result, reason: "movie_staging_checkpoint" }
    : result;
}

async function awaitOverlapVerification(
  input: UpgradeVerificationInput,
): Promise<Verification> {
  for (let poll = 0; poll < 30; poll++) {
    const result = await network.verifyMediaUpgradeInPlexV1(input);
    if (result.status !== "waiting") return result;
    await sleep("1 minute");
  }
  return { status: "protected", reason: SCAN_PENDING };
}

export function abortExposure(input: UpgradeIdentity) {
  return CancellationScope.nonCancellable(() =>
    runBatches(input, files.abortMediaUpgradeV1, "aborted"),
  );
}

export function isUncertainUpgradeActivity(error: unknown) {
  return error instanceof ActivityFailure && !isCancellation(error);
}

/** After verification succeeds, only the publication protocol owns recovery. */
export async function verifyBeforeReplacement(input: UpgradeIdentity) {
  let verification: Verification;
  try {
    const exposed = await runBatches(
      input,
      files.exposeMediaUpgradeV1,
      "exposed",
    );
    verification =
      exposed.status === "settled"
        ? await awaitOverlapVerification(input)
        : exposed;
  } catch (error) {
    // An Activity failure may have lost the receipt reply. Keep the exposure
    // for reconciliation unless the caller explicitly cancelled the work.
    if (isCancellation(error)) {
      try {
        await abortExposure(input);
      } catch {
        log.warn("Could not settle cancelled Media upgrade exposure", {
          operationId: input.operationId,
          attemptId: input.attemptId,
        });
      }
    }
    if (input.kind === "series-pack" && isUncertainUpgradeActivity(error))
      return {
        status: "blocked" as const,
        reason: UPGRADE_PUBLICATION_PENDING,
      };
    throw error;
  }
  if (verification.status === "verified") return verification;
  if (
    upgradeProofPending(verification.reason) ||
    (input.kind === "movie" && movieFileCheckpoint(verification.reason))
  )
    return { status: "blocked" as const, reason: verification.reason };
  const aborted = await abortExposure(input);
  const failure = aborted.status === "settled" ? verification : aborted;
  return {
    status:
      failure.status === "obsolete"
        ? ("obsolete" as const)
        : ("blocked" as const),
    reason: failure.reason,
  };
}

async function retryExpiredVerification<Result extends PublicationResult>(
  input: UpgradeVerificationInput | undefined,
  publish: () => Promise<Result>,
  expiredReason: string,
) {
  let result: Result;
  try {
    result = await publish();
  } catch (error) {
    if (input?.kind === "series-pack" && isUncertainUpgradeActivity(error))
      return {
        status: "blocked" as const,
        reason: UPGRADE_PUBLICATION_PENDING,
      };
    throw error;
  }
  if (
    input === undefined ||
    result.reason !== expiredReason ||
    (result.status !== "blocked" && result.status !== "protected")
  )
    return result;
  const renewed = await awaitOverlapVerification(input);
  return renewed.status === "verified"
    ? publish()
    : { status: "blocked" as const, reason: renewed.reason };
}

/** A typed expiry comes only from the Files boundary before it consumes proof. */
export function publishWithFreshUpgradeProof<Result extends PublicationResult>(
  input: UpgradeIdentity | undefined,
  publish: () => Promise<Result>,
) {
  return retryExpiredVerification(
    input,
    publish,
    "upgrade_overlap_verification_expired",
  );
}

/** Once Files commits the swap, guard the retry with the retained plan. */
export async function verifyCanonicalAndRetireAlias(input: UpgradeIdentity) {
  if (!patched(OVERLAP_PATCH))
    throw ApplicationFailure.nonRetryable(
      "Committed upgrade requires its overlap workflow protocol",
      "MediaUpgradeOverlapProtocolError",
    );
  const canonical = {
    ...input,
    phase: "canonical" as const,
  };
  const verification = await awaitOverlapVerification(canonical);
  if (verification.status !== "verified")
    return { status: "blocked" as const, reason: verification.reason };
  const retired = await retryExpiredVerification(
    canonical,
    () => runBatches(input, files.retireMediaUpgradeAliasV1, "retired"),
    "upgrade_canonical_verification_expired",
  );
  return retired.status === "settled"
    ? retired
    : { status: "blocked" as const, reason: retired.reason };
}
