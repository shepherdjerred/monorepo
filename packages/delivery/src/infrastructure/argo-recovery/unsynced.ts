import { z } from "zod";
import { DeliveryError } from "#domain/error.ts";
import type { DeploymentDetail, EvidenceInput } from "#shared/contract.ts";
import { deliveryOperationId } from "#shared/operation-id.ts";
import { fingerprint } from "#infrastructure/delivery-records.ts";
import { renderGitSource } from "#shared/model/application-render.ts";
import type { GitSource } from "#shared/model/recipe-contract.ts";
import type { ApplicationReader } from "#infrastructure/kubernetes/application-reader.ts";

export type SyncTarget = {
  application: string;
  stage: string;
  applySafetyStage: string | null;
  preSyncStages: readonly string[];
  declaredStages: readonly string[];
  /** The Helm chart a model recipe's apply-safety step writes, when it has one. */
  helmChart?: { repoURL: string; chart: string; chartComponent: string };
  /** The Git source a model recipe's apply-safety step writes, when it has one. */
  gitSource?: { body: GitSource; archiveComponent: string };
};

export type SettledApplicationReadback = {
  identity: string;
  evidence: EvidenceInput;
};

export const ArgoRecoverySchema = z.object({
  metadata: z.object({
    name: z.string(),
    resourceVersion: z.string().min(1),
    annotations: z.record(z.string(), z.string()),
  }),
  operation: z.unknown().optional(),
  status: z.object({
    operationState: z.object({
      phase: z.enum(["Running", "Terminating", "Succeeded", "Failed", "Error"]),
      finishedAt: z.iso.datetime({ offset: true }).optional(),
      operation: z.object({
        info: z.array(z.object({ name: z.string(), value: z.string() })),
      }),
    }),
    resources: z
      .array(
        z.object({
          kind: z.string(),
          health: z.object({ status: z.string() }).optional(),
        }),
      )
      .default([]),
  }),
});

const UnsyncedApplicationSchema = ArgoRecoverySchema.extend({
  spec: z.object({
    source: z.record(z.string(), z.unknown()),
  }),
  status: ArgoRecoverySchema.shape.status.extend({
    history: z
      .array(
        z.object({
          id: z.number(),
          source: z.record(z.string(), z.unknown()),
        }),
      )
      .min(1),
  }),
});

type UnsyncedApplication = z.infer<typeof UnsyncedApplicationSchema>;

/**
 * When any model Application target has not yet recorded its sync stage, every
 * recorded stage on the deployment must belong to a declared pre-sync step of
 * an unsynced target (apply-safety or a read-only gate such as players-offline)
 * or a declared step of a sibling Application whose sync stage is already
 * recorded. Deployments whose sync stages are all recorded take the existing
 * synced readback path; an unrecognised stage before sync fails closed rather
 * than assuming no external effect occurred (I2).
 */
export function requireKnownModelStages(
  detail: DeploymentDetail,
  targets: readonly SyncTarget[],
) {
  if (!targets.some((target) => target.applySafetyStage !== null)) return;
  const recorded = new Set(detail.stages.map((stage) => stage.key));
  if (targets.every((target) => recorded.has(target.stage))) return;
  const known = new Set(
    targets.flatMap((target) =>
      recorded.has(target.stage) ? target.declaredStages : target.preSyncStages,
    ),
  );
  for (const stage of detail.stages) {
    if (!known.has(stage.key))
      throw new DeliveryError(
        "CONFLICT",
        `Recovery cannot classify stage ${stage.key} for Application readback; keep target ownership`,
      );
  }
}

function requireQuiescentOwner(
  current: UnsyncedApplication,
  detail: DeploymentDetail,
  application: string,
) {
  const operation = current.status.operationState;
  const finishedAt = operation.finishedAt;
  const quiescent =
    current.metadata.name === application &&
    current.metadata.annotations["delivery.shepherdjerred.com/environment"] ===
      detail.environment.id &&
    (current.operation === undefined || current.operation === null) &&
    !["Running", "Terminating"].includes(operation.phase);
  if (!quiescent || finishedAt === undefined)
    throw new DeliveryError(
      "CONFLICT",
      `Argo ownership of ${application} differs or its work is unsettled; keep target ownership`,
    );
  if (
    current.status.resources.some(
      (entry) => entry.kind === "Job" && entry.health?.status !== "Healthy",
    )
  )
    throw new DeliveryError(
      "CONFLICT",
      "Application includes an unsettled Job; inspect it through its specialized recovery procedure",
    );
  return { operation, finishedAt };
}

function requirePriorOperation(
  current: UnsyncedApplication,
  detail: DeploymentDetail,
  target: SyncTarget,
) {
  const info = current.status.operationState.operation.info;
  const requests = info.filter(
    (entry) => entry.name === "ci.sjer.red/request-id",
  );
  const identities = info.filter(
    (entry) => entry.name === "ci.sjer.red/operation-id",
  );
  const priorRequestId = requests[0]?.value;
  const identity = identities[0]?.value;
  if (
    priorRequestId === undefined ||
    identity === undefined ||
    requests.length !== 1 ||
    identities.length !== 1
  )
    throw new DeliveryError(
      "CONFLICT",
      `Application ${target.application} has no unique prior operation identity; keep target ownership`,
    );
  const ownRequestId = deliveryOperationId(detail.deployment.id);
  const applySafetyId = detail.stages.find(
    (stage) => stage.key === target.applySafetyStage,
  )?.operationId;
  if (priorRequestId === ownRequestId || priorRequestId === applySafetyId)
    throw new DeliveryError(
      "CONFLICT",
      `Application ${target.application} carries this deployment's request without a recorded sync step; keep target ownership`,
    );
  return { priorRequestId, identity };
}

function latestHistory(current: UnsyncedApplication) {
  return current.status.history.reduce((left, right) =>
    left.id > right.id ? left : right,
  );
}

/**
 * The evidence clause when `spec.source` is exactly the Git source this
 * deployment's own apply-safety step renders from its frozen selection (the
 * archive's commit and every kustomize image at its frozen digest), else
 * null. The body is unsynced: the step writes automation off, history keeps
 * the last synced source, and the next release rewrites the body.
 */
function ownGitSource(
  current: UnsyncedApplication,
  detail: DeploymentDetail,
  target: SyncTarget,
  latest: { id: number },
): string | null {
  const git = target.gitSource;
  if (git === undefined) return null;
  const expected = renderGitSource(
    git.body,
    git.archiveComponent,
    detail.versionSet.components,
  );
  if (fingerprint(current.spec.source) !== fingerprint(expected)) return null;
  const images = expected.kustomize?.images.length ?? 0;
  return `spec.source is this deployment's own unsynced apply-safety body (${git.body.path} at ${expected.targetRevision} with ${String(images)} frozen kustomize image(s)); history ${String(latest.id)} remains the last synced source and the next release rewrites the body`;
}

/**
 * The evidence clause when `spec.source` is the last synced history entry or
 * exactly this deployment's own Git source, else null; both readers accept
 * those, and only the never-requested one also accepts a Helm chart body.
 */
function historyOrOwnGitSource(
  current: UnsyncedApplication,
  detail: DeploymentDetail,
  target: SyncTarget,
) {
  const latest = latestHistory(current);
  const written =
    fingerprint(current.spec.source) === fingerprint(latest.source)
      ? `spec.source matches history ${String(latest.id)}`
      : ownGitSource(current, detail, target, latest);
  return { latest, written };
}

/**
 * The never-synced proof's written source: the last synced history entry,
 * or exactly the Git source this deployment's own apply-safety step wrote.
 */
function requireSyncedHistorySource(
  current: UnsyncedApplication,
  detail: DeploymentDetail,
  target: SyncTarget,
) {
  const { latest, written } = historyOrOwnGitSource(current, detail, target);
  if (written !== null) return written;
  throw new DeliveryError(
    "CONFLICT",
    `Application ${target.application} holds an unsynced spec.source differing from history ${String(latest.id)}; restore the last synced source before settling`,
  );
}

/**
 * Proves a model Application target whose sync stage was never recorded (I2,
 * AI-423, AI-446): either the environment has never accepted a release and the
 * Application is absent, or the live Application is quiescent, owned by this
 * environment, still carries the last synced history entry's `spec.source` (no
 * stale written body), and its last Argo operation belongs to an earlier
 * deployment rather than this one.
 */
/**
 * The written `spec.source` the never-requested proof accepts: the source
 * Argo last synced (history), exactly the chart this deployment's own
 * apply-safety step wrote (its frozen chart component's revision), or
 * exactly the Git source that step renders (its archive's commit and frozen
 * kustomize images), so a body is never attributed to this deployment by
 * absence.
 */
function classifyWrittenSource(
  current: UnsyncedApplication,
  detail: DeploymentDetail,
  target: SyncTarget,
) {
  const { latest, written } = historyOrOwnGitSource(current, detail, target);
  if (written !== null) return written;
  const chart = target.helmChart;
  const selected =
    chart === undefined
      ? undefined
      : detail.versionSet.components[chart.chartComponent]?.version;
  const source = current.spec.source;
  if (
    chart !== undefined &&
    selected !== undefined &&
    source["repoURL"] === chart.repoURL &&
    source["chart"] === chart.chart &&
    source["targetRevision"] === selected
  )
    return `spec.source is this deployment's own unsynced apply-safety body (${chart.chart} ${selected}); history ${String(latest.id)} remains the last synced source and the next release rewrites the body`;
  throw new DeliveryError(
    "CONFLICT",
    `Application ${target.application} holds a spec.source that is neither history ${String(latest.id)} nor this deployment's selected source; keep target ownership`,
  );
}

/**
 * Proves a model Application target whose sync stage was recorded but whose
 * request never reached an Argo operation (AI-884, D5, I2): a pre-sync guard
 * refused after the stage was recorded. The live Application is quiescent and
 * owned by this environment; its last operation carries an earlier request
 * and finished before this sync stage started, so no operation of this
 * deployment can have run since; and its `spec.source` is either the last
 * synced history entry or exactly this deployment's own apply-safety body.
 */
export function inspectNeverRequestedSync(
  raw: unknown,
  detail: DeploymentDetail,
  target: SyncTarget,
  sync: {
    stage: { operationId: string; status: string; startedAt: string | null };
    reason: string;
  },
): SettledApplicationReadback {
  const { stage, reason } = sync;
  if (stage.status !== "running" || stage.startedAt === null)
    throw new DeliveryError(
      "CONFLICT",
      `Sync stage ${target.stage} is not an open request; keep target ownership`,
    );
  const parsed = UnsyncedApplicationSchema.safeParse(raw);
  if (raw === null || !parsed.success)
    throw new DeliveryError(
      "CONFLICT",
      `Application ${target.application} records no finished operation to inspect; keep target ownership`,
    );
  const current = parsed.data;
  const { operation, finishedAt } = requireQuiescentOwner(
    current,
    detail,
    target.application,
  );
  const { priorRequestId, identity } = requirePriorOperation(
    current,
    detail,
    target,
  );
  if (priorRequestId === stage.operationId)
    throw new DeliveryError(
      "CONFLICT",
      `Application ${target.application} carries this deployment's sync request; take the synced readback`,
    );
  if (Date.parse(finishedAt) >= Date.parse(stage.startedAt))
    throw new DeliveryError(
      "CONFLICT",
      `Application ${target.application}'s last operation finished after sync stage ${target.stage} started; keep target ownership`,
    );
  const written = classifyWrittenSource(current, detail, target);
  return {
    identity,
    evidence: {
      kind: "reconciliation",
      operationId: identity,
      summary: `Independent Application readback (sync request ${stage.operationId} never reached an operation): ${current.metadata.name}, resourceVersion ${current.metadata.resourceVersion}, last operation ${identity} for prior request ${priorRequestId}, phase ${operation.phase}, finished ${finishedAt} before the sync stage started ${stage.startedAt}; ${written}. ${reason}`,
    },
  };
}

export async function inspectUnsyncedTarget(
  readApplication: ApplicationReader,
  detail: DeploymentDetail,
  target: SyncTarget,
  reason: string,
): Promise<SettledApplicationReadback> {
  if (target.applySafetyStage === null)
    throw new DeliveryError(
      "CONFLICT",
      `Deployment has no recorded reconciliation operation for ${target.application} to inspect`,
    );
  const raw = await readApplication(target.application);
  if (raw === null) {
    if (detail.previousAcceptedVersionSet !== null)
      throw new DeliveryError(
        "CONFLICT",
        `Application ${target.application} does not exist; keep target ownership`,
      );
    const identity = deliveryOperationId(detail.deployment.id);
    return {
      identity,
      evidence: {
        kind: "reconciliation",
        operationId: identity,
        summary: `Independent Application readback (no sync requested): ${target.application} is absent before any accepted release. ${reason}`,
      },
    };
  }
  const parsed = UnsyncedApplicationSchema.safeParse(raw);
  if (!parsed.success)
    throw new DeliveryError(
      "CONFLICT",
      `Deployment has no recorded reconciliation operation for ${target.application} to inspect`,
    );
  const current = parsed.data;
  const { operation, finishedAt } = requireQuiescentOwner(
    current,
    detail,
    target.application,
  );
  const { priorRequestId, identity } = requirePriorOperation(
    current,
    detail,
    target,
  );
  const written = requireSyncedHistorySource(current, detail, target);
  return {
    identity,
    evidence: {
      kind: "reconciliation",
      operationId: identity,
      summary: `Independent Application readback (no sync requested): ${current.metadata.name}, resourceVersion ${current.metadata.resourceVersion}, ${written}, prior request ${priorRequestId}, operation ${identity}, phase ${operation.phase}, finished ${finishedAt}. ${reason}`,
    },
  };
}
