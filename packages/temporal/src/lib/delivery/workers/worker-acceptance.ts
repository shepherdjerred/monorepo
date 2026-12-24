import { z } from "zod";
import {
  DeploymentSchema,
  WorkerRolloutSnapshotSchema,
  type DeploymentDetail,
} from "@shepherdjerred/delivery/contract";
import { workerRolloutTarget, withStageWorkerPool } from "./worker-pool.ts";

/** Job input retains the immutable request identity and the restored acceptance. */
export const WorkerRoutingSnapshotSchema = WorkerRolloutSnapshotSchema.extend({
  deployment: DeploymentSchema.pick({
    id: true,
    environmentId: true,
    serviceId: true,
    versionSetRevisionId: true,
    pipelineRevisionId: true,
    configurationId: true,
    kind: true,
    sourceEnvironmentId: true,
    monitorState: true,
    restoredDeploymentId: true,
    status: true,
    finishedAt: true,
    workerSnapshot: true,
  }),
});
export type WorkerRoutingSnapshot = z.infer<typeof WorkerRoutingSnapshotSchema>;
export const WorkerRoutingInputSchema = z.strictObject({
  detail: WorkerRoutingSnapshotSchema,
  restored: WorkerRoutingSnapshotSchema.nullable(),
  /** The source acceptance of a promotion whose source has moved forward (M2). */
  promoted: WorkerRoutingSnapshotSchema.optional(),
});

const ACCEPTED_WORKER_KINDS: ReadonlySet<string> = new Set([
  "deploy",
  "promote",
  "rollback",
  "rebind",
  "retire-host",
  "carry",
]);

export type WorkerAcceptanceMode =
  | "prerequisite"
  | "restoration"
  | "source-acceptance";
/** The recorded acceptance a rollout rests on instead of beta's live routing. */
export type EarlierAcceptance = {
  restored?: WorkerRoutingSnapshot | null;
  promoted?: WorkerRoutingSnapshot | undefined;
};

/**
 * A rollback restores accepted production evidence, and an approved promotion
 * whose source moved forward rests on the source's settled acceptance: neither
 * reads beta's mutable Current. Every other rollout proves beta live.
 */
export function workerAcceptanceMode(
  detail: WorkerRoutingSnapshot,
  { restored = null, promoted }: EarlierAcceptance = {},
): WorkerAcceptanceMode {
  const request = detail.deployment;
  if (promoted !== undefined) {
    if (restored !== null)
      throw new Error("A worker rollout carries one earlier acceptance");
    requirePromotedAcceptance(detail, promoted);
    return "source-acceptance";
  }
  if (request.kind !== "rollback") {
    if (restored !== null || request.restoredDeploymentId !== null)
      throw new Error("Only a rollback may carry a restored worker acceptance");
    return "prerequisite";
  }
  if (restored === null)
    throw new Error("Rollback requires its previously accepted deployment");
  requireRestoredSelection(detail, restored);
  requireRestoredImage(detail, restored);
  return "restoration";
}

function requirePromotedAcceptance(
  detail: WorkerRoutingSnapshot,
  promoted: WorkerRoutingSnapshot,
) {
  const request = detail.deployment;
  const accepted = promoted.deployment;
  if (
    request.kind !== "promote" ||
    request.sourceEnvironmentId === null ||
    accepted.environmentId !== request.sourceEnvironmentId ||
    accepted.serviceId !== request.serviceId ||
    accepted.versionSetRevisionId !== request.versionSetRevisionId ||
    detail.versionSet.id !== request.versionSetRevisionId ||
    promoted.versionSet.id !== accepted.versionSetRevisionId ||
    accepted.status !== "succeeded" ||
    accepted.finishedAt === null ||
    !ACCEPTED_WORKER_KINDS.has(accepted.kind) ||
    (accepted.monitorState !== "settled" &&
      accepted.monitorState !== "unmonitored")
  )
    throw new Error(
      "Promotion requires its source's settled acceptance of the exact set revision",
    );
  requireAcceptedImage(detail, promoted, {
    environmentId: accepted.environmentId,
    target: workerRolloutTarget(promoted)?.target,
    label: "Promoted",
  });
}

function requireRestoredSelection(
  detail: WorkerRoutingSnapshot,
  restored: WorkerRoutingSnapshot,
) {
  const request = detail.deployment;
  if (
    request.restoredDeploymentId !== restored.deployment.id ||
    request.id === restored.deployment.id ||
    restored.deployment.status !== "succeeded" ||
    restored.deployment.finishedAt === null ||
    !ACCEPTED_WORKER_KINDS.has(restored.deployment.kind)
  )
    throw new Error(
      "Rollback requires its exact previously accepted deployment",
    );
  for (const key of [
    "environmentId",
    "serviceId",
    "versionSetRevisionId",
    "pipelineRevisionId",
    "configurationId",
  ] as const) {
    if (request[key] !== restored.deployment[key])
      throw new Error(`Restored worker acceptance differs at ${key}`);
  }
  if (
    request.versionSetRevisionId !== detail.versionSet.id ||
    restored.deployment.versionSetRevisionId !== restored.versionSet.id ||
    request.pipelineRevisionId !== detail.pipeline.id ||
    restored.deployment.pipelineRevisionId !== restored.pipeline.id
  )
    throw new Error(
      "Restored worker selection differs from its frozen records",
    );
}

function requireRestoredImage(
  detail: WorkerRoutingSnapshot,
  restored: WorkerRoutingSnapshot,
) {
  requireAcceptedImage(detail, restored, {
    environmentId: detail.deployment.environmentId,
    target: workerRolloutTarget(detail)?.target,
    label: "Rollback",
  });
}

/** Whether a frozen pool of the expected environment and target served exactly this image. */
function servedCandidate(
  pool: WorkerRoutingSnapshot["deployment"]["workerSnapshot"],
  artifact: { id: string; sourceRevision: string; uri: string; digest: string },
  expected: { environmentId: string; target: string | undefined },
) {
  return (
    pool?.environmentId === expected.environmentId &&
    pool.target === expected.target &&
    pool.candidateBuildId === artifact.sourceRevision &&
    pool.versions.some(
      (worker) =>
        worker.replicas === 1 &&
        worker.buildId === artifact.sourceRevision &&
        worker.artifactId === artifact.id &&
        worker.image === `${artifact.uri}@${artifact.digest}`,
    )
  );
}

/** The worker rollout a snapshot's recipe declares and the image it selects. */
function rolloutImage(snapshot: WorkerRoutingSnapshot) {
  const policy = workerRolloutTarget(snapshot);
  const image =
    policy === undefined
      ? undefined
      : snapshot.versionSet.components[policy.imageComponent];
  return { policy, image: image?.kind === "image" ? image : undefined };
}

/** The earlier acceptance ran the exact image, in the pool of its own environment and target. */
function requireAcceptedImage(
  detail: WorkerRoutingSnapshot,
  restored: WorkerRoutingSnapshot,
  expected: {
    environmentId: string;
    target: string | undefined;
    label: string;
  },
) {
  const { policy, image: artifact } = rolloutImage(detail);
  const { policy: previousPolicy, image: previousArtifact } =
    rolloutImage(restored);
  if (
    artifact === undefined ||
    previousArtifact === undefined ||
    previousPolicy?.target !== expected.target ||
    previousPolicy?.imageComponent !== policy?.imageComponent ||
    artifact.id !== previousArtifact.id ||
    artifact.sourceRevision !== previousArtifact.sourceRevision ||
    artifact.uri !== previousArtifact.uri ||
    artifact.digest !== previousArtifact.digest ||
    !servedCandidate(restored.deployment.workerSnapshot, artifact, expected)
  )
    throw new Error(
      `${expected.label} image lacks matching accepted worker evidence`,
    );
}

/**
 * Both values come from authenticated Delivery reads, then freeze into the
 * Job with only their stage pools: routing and restored acceptance read no
 * retired host (see stageWorkerPool).
 */
export function workerRoutingInput(
  detail: DeploymentDetail,
  restored: DeploymentDetail | null,
  promoted?: DeploymentDetail,
) {
  const input = WorkerRoutingInputSchema.parse({
    detail: withStageWorkerPool(detail),
    restored: restored === null ? null : withStageWorkerPool(restored),
    ...(promoted === undefined
      ? {}
      : { promoted: withStageWorkerPool(promoted) }),
  });
  workerAcceptanceMode(input.detail, input);
  return input;
}
