import { z } from "zod";
import { DeliveryError } from "#domain/error.ts";
import type { DeploymentDetail, EvidenceInput } from "#shared/contract.ts";
import { deliveryOperationId } from "#shared/operation-id.ts";
import { fingerprint } from "#infrastructure/delivery-records.ts";
import type { ApplicationReader } from "#infrastructure/kubernetes/application-reader.ts";
import { renderApplication } from "#shared/model/application-render.ts";
import type { RecipeDefinition } from "#shared/model/recipe-contract.ts";
import { requireAcceptedSelfHealingSource } from "./accepted-self-heal.ts";

type KubernetesRecipe = Extract<
  RecipeDefinition,
  { kind: "kubernetes-application" }
>;

export type SyncTarget = {
  application: string;
  stage: string;
  applySafetyStage: string | null;
  preSyncStages: readonly string[];
  declaredStages: readonly string[];
  /** The Helm chart a model recipe's apply-safety step writes, when it has one. */
  helmChart?: { repoURL: string; chart: string; chartComponent: string };
  /** The model recipe whose apply-safety step writes the Application body. */
  recipe?: KubernetesRecipe;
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
      syncResult: z
        .object({
          resources: z
            .array(
              z.object({
                kind: z.string(),
                name: z.string().optional(),
                namespace: z.string().optional(),
                status: z.string().optional(),
                hookPhase: z.string().optional(),
              }),
            )
            .default([]),
        })
        .optional(),
    }),
    resources: z
      .array(
        z.object({
          kind: z.string(),
          name: z.string().optional(),
          namespace: z.string().optional(),
          health: z.object({ status: z.string() }).optional(),
        }),
      )
      .default([]),
  }),
});

/**
 * ArgoCD omits `health` on completed `batch/v1` Jobs in `status.resources`.
 * A Job without `health.status === "Healthy"` is settled only when `health`
 * itself is absent (never Progressing/Degraded/Suspended) and the finished
 * `Succeeded` operation's `syncResult.resources` records that exact named
 * Job as `status: "Synced"` and `hookPhase: "Succeeded"`. Any other Job
 * fails closed.
 */
export function requireSettledJobs(
  current: z.infer<typeof ArgoRecoverySchema>,
) {
  const operation = current.status.operationState;
  const syncedJobs =
    operation.phase === "Succeeded"
      ? (operation.syncResult?.resources ?? []).filter(
          (entry) =>
            entry.kind === "Job" &&
            entry.name !== undefined &&
            entry.status === "Synced" &&
            entry.hookPhase === "Succeeded",
        )
      : [];
  const settled = (
    entry: z.infer<typeof ArgoRecoverySchema>["status"]["resources"][number],
  ) =>
    entry.health?.status === "Healthy" ||
    (entry.health === undefined &&
      entry.name !== undefined &&
      syncedJobs.some(
        (result) =>
          result.name === entry.name && result.namespace === entry.namespace,
      ));
  if (
    current.status.resources.some(
      (entry) => entry.kind === "Job" && !settled(entry),
    )
  )
    throw new DeliveryError(
      "CONFLICT",
      "Application includes an unsettled Job; inspect it through its specialized recovery procedure",
    );
}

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
  requireSettledJobs(current);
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

/** The fields the own-written-body proof reads beyond the recovery schema. */
const WrittenBodySchema = z.object({
  spec: z.object({
    sources: z.tuple([]).optional(),
    syncPolicy: z
      .object({
        automated: z
          .object({ enabled: z.boolean().nullish() })
          .nullable()
          .optional(),
      })
      .nullable()
      .optional(),
  }),
  status: z.object({
    operationState: z.object({
      syncResult: z
        .object({ source: z.record(z.string(), z.unknown()) })
        .optional(),
    }),
  }),
});

/**
 * The Application `spec.source` the recipe renders over one frozen
 * selection, or null when there is none or it cannot render (a component the
 * recipe binds is missing): such a body is never attributed to it.
 */
function renderedSource(
  recipe: KubernetesRecipe,
  environmentId: string,
  selection: {
    configuration: { content: Readonly<Record<string, string>> } | null;
    versionSet: {
      components: DeploymentDetail["versionSet"]["components"];
    } | null;
  },
) {
  const { configuration, versionSet } = selection;
  if (configuration === null || versionSet === null) return null;
  try {
    return renderApplication({
      recipe,
      environmentId,
      configuration: configuration.content,
      artifacts: versionSet.components,
    }).spec.source;
  } catch {
    return null;
  }
}

type WrittenSourceProof = {
  raw: unknown;
  current: UnsyncedApplication;
  detail: DeploymentDetail;
  target: SyncTarget;
  finishedAt: string;
};

/**
 * Argo has applied nothing since the previous accepted release: the written
 * body's automation is off, and the latest history entry is both the source
 * the last operation synced and the previous accepted selection rendered by
 * the same recipe.
 */
function requireAcceptedHistory(
  proof: WrittenSourceProof,
  recipe: KubernetesRecipe,
  refuse: (why: string) => DeliveryError,
) {
  const { raw, current, detail } = proof;
  const latest = latestHistory(current);
  const extra = WrittenBodySchema.safeParse(raw);
  if (!extra.success)
    throw refuse(
      "its single-source sync policy or last sync result is unreadable",
    );
  const automated = extra.data.spec.syncPolicy?.automated;
  if (
    automated !== undefined &&
    automated !== null &&
    automated.enabled !== false
  )
    throw refuse("automated sync is enabled");
  const synced = extra.data.status.operationState.syncResult?.source;
  if (
    synced === undefined ||
    current.status.operationState.phase !== "Succeeded" ||
    fingerprint(synced) !== fingerprint(latest.source)
  )
    throw refuse(
      `its last operation did not sync history ${String(latest.id)}`,
    );
  const accepted = renderedSource(recipe, detail.environment.id, {
    configuration: detail.previousAcceptedConfiguration,
    versionSet: detail.previousAcceptedVersionSet,
  });
  if (accepted === null || fingerprint(accepted) !== fingerprint(latest.source))
    throw refuse(
      `history ${String(latest.id)} is not the previous accepted selection`,
    );
  return `history ${String(latest.id)} sha256 ${fingerprint(latest.source)} is the previous accepted version set ${detail.previousAcceptedVersionSet?.id ?? ""}, synced by the last operation`;
}

/**
 * Proves a written `spec.source` that differs from the last synced history
 * entry is exactly this deployment's own apply-safety body, written and
 * never synced (AI-1251): the body equals the recipe rendered over this
 * deployment's frozen selection, the last operation (an earlier request,
 * already checked) finished before this deployment's apply-safety stage
 * started, and `requireAcceptedHistory` holds. Anything else keeps the
 * refusal: restore the last synced source first.
 */
function proveOwnWrittenSource(proof: WrittenSourceProof) {
  const { current, detail, target, finishedAt } = proof;
  const refuse = (why: string) =>
    new DeliveryError(
      "CONFLICT",
      `Application ${target.application} holds an unsynced spec.source differing from history ${String(latestHistory(current).id)} that is not provably this deployment's own apply-safety body (${why}); restore the last synced source before settling`,
    );
  const { recipe } = target;
  if (recipe === undefined) throw refuse("no model recipe");
  const safety = detail.stages.find(
    (stage) => stage.key === target.applySafetyStage,
  );
  if (
    safety?.deploymentId !== detail.deployment.id ||
    safety.startedAt === null
  )
    throw refuse("no apply-safety stage of this deployment started");
  if (!(Date.parse(finishedAt) < Date.parse(safety.startedAt)))
    throw refuse(
      `its last operation finished ${finishedAt}, not before apply-safety started ${safety.startedAt}`,
    );
  const written = renderedSource(recipe, detail.environment.id, detail);
  if (
    written === null ||
    fingerprint(current.spec.source) !== fingerprint(written)
  )
    throw refuse("it differs from this deployment's rendered selection");
  const history = requireAcceptedHistory(proof, recipe, refuse);
  return `spec.source sha256 ${fingerprint(written)} is this deployment's own unsynced apply-safety body (version set ${detail.versionSet.id}); ${history}, which finished before apply-safety started ${safety.startedAt}; automation is off and the next release rewrites the body`;
}

/**
 * The written `spec.source` the never-requested proof accepts: the source
 * Argo last synced (history), exactly the chart this deployment's own
 * apply-safety step wrote (its frozen chart component's revision), or, for a
 * Git source, exactly the body that step renders over this deployment's
 * frozen selection (the archive's commit and every Kustomize image at its
 * frozen digest), so a body is never attributed to this deployment by
 * absence.
 */
function classifyWrittenSource(
  current: UnsyncedApplication,
  detail: DeploymentDetail,
  target: SyncTarget,
) {
  const latest = latestHistory(current);
  if (fingerprint(current.spec.source) === fingerprint(latest.source))
    return `spec.source matches history ${String(latest.id)}`;
  const git =
    target.helmChart === undefined && target.recipe !== undefined
      ? renderedSource(target.recipe, detail.environment.id, detail)
      : null;
  if (git !== null && fingerprint(current.spec.source) === fingerprint(git))
    return `spec.source sha256 ${fingerprint(git)} is this deployment's own unsynced Git apply-safety body (version set ${detail.versionSet.id}); history ${String(latest.id)} remains the last synced source and the next release rewrites the body`;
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
    `Application ${target.application} holds a spec.source that is neither history ${String(latest.id)} nor this deployment's own apply-safety body; keep target ownership`,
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
  requireAcceptedSelfHealingSource(raw, detail, target.application);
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

/**
 * Proves a model Application target whose sync stage was never recorded (I2,
 * AI-423, AI-446, AI-1251): either the environment has never accepted a
 * release and the Application is absent, or the live Application is
 * quiescent, owned by this environment, its last Argo operation belongs to an
 * earlier deployment rather than this one, and it carries either the last
 * synced history entry's `spec.source` or exactly this deployment's own
 * written, never-synced apply-safety body (`proveOwnWrittenSource`).
 */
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
  const latest = latestHistory(current);
  if (fingerprint(current.spec.source) === fingerprint(latest.source))
    requireAcceptedSelfHealingSource(raw, detail, target.application);
  const source =
    fingerprint(current.spec.source) === fingerprint(latest.source)
      ? `spec.source matches history ${String(latest.id)}`
      : proveOwnWrittenSource({ raw, current, detail, target, finishedAt });
  return {
    identity,
    evidence: {
      kind: "reconciliation",
      operationId: identity,
      summary: `Independent Application readback (no sync requested): ${current.metadata.name}, resourceVersion ${current.metadata.resourceVersion}, ${source}, prior request ${priorRequestId}, operation ${identity}, phase ${operation.phase}, finished ${finishedAt}. ${reason}`,
    },
  };
}
