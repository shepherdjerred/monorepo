import { ApplicationFailure } from "@temporalio/common";
import { z } from "zod";
import { DELIVERY_WORKER_RECOVERY_REFUSED } from "#shared/delivery-executor.ts";
import {
  CompleteWorkerRecoverySchema,
  retiringWorkerIdsOf,
  type CompleteWorkerRecovery,
  type WorkerRecoveryContext,
  type WorkerPoolSnapshot,
  type EvidenceInput,
} from "@shepherdjerred/delivery/contract";
import { deliveryWorkerPool } from "./worker-pool.ts";
import {
  deliveryOperationId,
  deliverySelection,
} from "#lib/delivery/selection.ts";
import { verifyPrunePendingArgoRelease } from "#lib/delivery/argocd-proof.ts";
import {
  requireLegacyWorkerCoverage,
  verifyWorkerBaselinePods,
  verifyWorkerPoolPods,
} from "./worker-hosts.ts";
import { workerSourceFingerprint } from "./worker-source.ts";
import {
  classifyFailedSync,
  executorStoppedUnsynced,
  failedOperation,
  recoverySync,
  rolloutCandidateWasNotLive,
  settledNote,
} from "./worker-recovery-failed-sync.ts";
import {
  modelWorkerRecovery,
  requirePlannedRecoveryRoutes,
  requireUnsyncedModelSource,
  type ModelWorkerRecovery,
} from "./worker-recovery-model.ts";
import {
  classifyUnsubmittedSync,
  stoppedBeforeSubmission,
} from "./worker-recovery-unsubmitted.ts";

/**
 * A refusal the frozen deployment record itself decides: its identity,
 * recorded stages or owned request cannot be proven, and a retry would read
 * the same record. It is never retried. A live observation that does not
 * match yet (sync, health, Pods, routes, a change during the proof) stays
 * an ordinary error, which the inspect Activity retries while the target
 * settles, as during a Kubernetes API restart.
 */
function refused(message: string) {
  return ApplicationFailure.nonRetryable(
    message,
    DELIVERY_WORKER_RECOVERY_REFUSED,
  );
}

export type WorkerRecoveryEffects = {
  workflowClosed: (deploymentId: string) => Promise<string>;
  /** The Application object as the API's own reader observed it (D5, I2). */
  readApplication: (path: string) => Promise<unknown>;
  resources: (
    application: string,
    kind: "Deployment" | "Pod",
  ) => Promise<unknown[]>;
  terminalJobs: (context: WorkerRecoveryContext) => Promise<EvidenceInput[]>;
  pollers: (pool: WorkerPoolSnapshot) => Promise<void>;
  routes: (
    pool: WorkerPoolSnapshot,
  ) => Promise<CompleteWorkerRecovery["routes"]>;
  noCandidateReferences: (pool: WorkerPoolSnapshot) => Promise<void>;
};

function ownedRecoveryArgo(
  before: unknown,
  detail: WorkerRecoveryContext["deployment"],
  model: ModelWorkerRecovery | null,
) {
  // A model deployment's sync carries its request id over the frozen recipe's selection.
  const { selection, operationId } =
    model === null
      ? deliverySelection(detail)
      : { selection: model.selection(), operationId: model.requestId };
  const request = z
    .object({
      status: z.object({
        operationState: z.object({
          operation: z.object({
            info: z.array(z.object({ name: z.string(), value: z.string() })),
          }),
        }),
      }),
    })
    .parse(before)
    .status.operationState.operation.info.find(
      (entry) => entry.name === "ci.sjer.red/request-id",
    )?.value;
  const bootstrapId =
    model === null
      ? deliveryOperationId(`${detail.deployment.id}:worker-bootstrap`)
      : undefined;
  if (
    request === undefined ||
    (request !== operationId && request !== bootstrapId)
  )
    throw refused(
      "Recovery Argo operation is not owned by this frozen deployment",
    );
  const expected = selection;
  return {
    receipt: verifyPrunePendingArgoRelease(before, expected, request)
      .operationId,
    expected,
    request,
  };
}

async function requireUnappliedWorkerHosts(
  context: WorkerRecoveryContext,
  pool: WorkerPoolSnapshot,
  effects: WorkerRecoveryEffects,
  before: unknown,
) {
  const detail = context.deployment;
  const application = deliverySelection(detail).selection.application;
  const allowBootstrapIntent = unappliedBootstrapIntent(detail, before);
  // Only read-only image inspection can precede source effect intent. Unknown stages fail closed.
  if (
    detail.stages.some(
      (stage) =>
        ![
          "worker-image-provenance",
          "preflight",
          "worker-baseline",
          "worker-prior-source",
        ].includes(stage.key) &&
        !(allowBootstrapIntent && stage.key === "worker-host-bootstrap"),
    )
  )
    throw refused("Recovery cannot classify an unowned pre-effect stage");
  const prior = detail.stages.find(
    (stage) =>
      stage.key === "worker-prior-source" && stage.status === "succeeded",
  );
  if (prior?.operationId !== workerSourceFingerprint(before))
    throw refused(
      "Recovery prior source or ownership changed, or was never captured",
    );
  await requireOriginalHosts(context, pool, effects, application);
}

/** Reconstructs the live pool before this deployment's sync took effect. */
export function unappliedWorkerPool(
  pool: WorkerPoolSnapshot,
  deploymentId: string,
): WorkerPoolSnapshot {
  if (pool.workerOperation === "baseline") return pool;
  if (pool.workerOperation === "retire") {
    const retiring = new Set(retiringWorkerIdsOf(pool));
    return {
      ...pool,
      versions: pool.versions.map((worker) =>
        retiring.has(worker.id)
          ? {
              ...worker,
              replicas: 1,
              generation: Math.max(0, worker.generation - 1),
              retiredAt: null,
            }
          : worker,
      ),
    };
  }
  return {
    ...pool,
    versions: pool.versions.filter(
      (worker) => worker.introducedByDeploymentId !== deploymentId,
    ),
  };
}

/** No source sync reached the hosts: the original pool still serves, and an unapplied rollout candidate serves nowhere. */
async function requireOriginalHosts(
  context: WorkerRecoveryContext,
  pool: WorkerPoolSnapshot,
  effects: WorkerRecoveryEffects,
  application: string,
) {
  const detail = context.deployment;
  const observed = unappliedWorkerPool(pool, detail.deployment.id);
  requireLegacyWorkerCoverage(
    await effects.resources(application, "Deployment"),
    observed,
  );
  const pods = await effects.resources(application, "Pod");
  if (rolloutCandidateWasNotLive(context, pool)) {
    await effects.noCandidateReferences(pool);
    const candidate = pool.versions.find(
      (worker) => worker.buildId === pool.candidateBuildId,
    );
    const family =
      pool.target === "central"
        ? "central-workflows"
        : `${pool.target}-workflows`;
    for (const pod of pods) {
      const actual = z
        .object({
          metadata: z.object({
            labels: z.record(z.string(), z.string()).default({}),
          }),
          spec: z.object({
            containers: z.array(z.object({ image: z.string() })),
          }),
        })
        .parse(pod);
      if (
        actual.metadata.labels["worker-family"] === family &&
        actual.spec.containers.some((container) =>
          container.image.endsWith(`@${candidate?.digest ?? "missing"}`),
        )
      )
        throw new Error(
          "Unapplied candidate unexpectedly has a live worker Pod",
        );
    }
  }
  verifyWorkerBaselinePods(pods, observed);
}

/** A recorded bootstrap intent is not proof that its source PATCH was accepted. */
function unappliedBootstrapIntent(
  detail: WorkerRecoveryContext["deployment"],
  before: unknown,
) {
  const bootstrap = detail.stages.filter(
    (stage) => stage.key === "worker-host-bootstrap",
  );
  const prior = detail.stages.find(
    (stage) => stage.key === "worker-prior-source",
  );
  return (
    detail.deployment.workerSnapshot?.workerOperation === "rollout" &&
    bootstrap.length === 1 &&
    bootstrap[0]?.status === "running" &&
    bootstrap[0].operationId ===
      deliveryOperationId(`${detail.deployment.id}:worker-bootstrap`) &&
    ["worker-prior-source", "worker-image-provenance", "preflight"].every(
      (key) =>
        detail.stages.filter(
          (stage) => stage.key === key && stage.status === "succeeded",
        ).length === 1,
    ) &&
    detail.stages.every((stage) =>
      [
        "worker-prior-source",
        "worker-image-provenance",
        "preflight",
        "worker-host-bootstrap",
      ].includes(stage.key),
    ) &&
    prior?.operationId === workerSourceFingerprint(before)
  );
}

async function recheckUnappliedBootstrap(
  context: WorkerRecoveryContext,
  pool: WorkerPoolSnapshot,
  effects: WorkerRecoveryEffects,
  observed: {
    application: unknown;
    pool: WorkerPoolSnapshot;
    workflowId: string;
    jobs: EvidenceInput[];
    routes: CompleteWorkerRecovery["routes"];
  },
) {
  await requireUnappliedWorkerHosts(
    context,
    pool,
    effects,
    observed.application,
  );
  await effects.pollers(observed.pool);
  if (
    (await effects.workflowClosed(context.deployment.deployment.id)) !==
      observed.workflowId ||
    JSON.stringify(await effects.terminalJobs(context)) !==
      JSON.stringify(observed.jobs) ||
    JSON.stringify(await effects.routes(pool)) !==
      JSON.stringify(observed.routes)
  )
    throw new Error("Unapplied bootstrap observations changed during proof");
  const final = await effects.readApplication(
    encodeURIComponent(
      deliverySelection(context.deployment).selection.application,
    ),
  );
  recoverySync(final, false);
  if (
    workerSourceFingerprint(final) !==
    workerSourceFingerprint(observed.application)
  )
    throw new Error("Application changed after unapplied bootstrap recheck");
}

function requireStableRecoveryRoutes(
  pool: WorkerPoolSnapshot,
  routes: CompleteWorkerRecovery["routes"],
) {
  const live = new Set(
    pool.versions
      .filter((worker) => worker.replicas === 1)
      .map((worker) => worker.buildId),
  );
  const expectedRoutes = pool.versions[0]?.host.routes;
  if (
    routes.length !== expectedRoutes?.length ||
    routes.some(
      (route, index) =>
        !live.has(route.currentBuildId) ||
        route.routingConflictToken.length === 0 ||
        JSON.stringify({
          namespace: route.namespace,
          deploymentName: route.deploymentName,
          taskQueue: route.taskQueue,
        }) !== JSON.stringify(expectedRoutes[index]),
    )
  )
    throw new Error(
      "Recovery lacks stable routing and retained hosts in every served namespace",
    );
}

/**
 * Which ownership the recorded stages prove, after checking the hosts that
 * classification implies: an owned sync, a failed owned sync before routing,
 * an unapplied or unsynced source, or a v1 bootstrap intent.
 */
async function classifyRecovery(
  context: WorkerRecoveryContext,
  pool: WorkerPoolSnapshot,
  effects: WorkerRecoveryEffects,
  target: { model: ModelWorkerRecovery | null; name: string; before: unknown },
) {
  const { model, name, before } = target;
  const detail = context.deployment;
  // A recorded sync step whose request never reached Argo (AI-1480) is a
  // written, never-synced body, settled only on its strict proof.
  if (model !== null && stoppedBeforeSubmission(before, model)) {
    const unsubmitted = classifyUnsubmittedSync(before, detail, model);
    await requireOriginalHosts(context, pool, effects, name);
    return {
      ...unsubmitted,
      checkRoutes: (routes: CompleteWorkerRecovery["routes"]) => {
        requireRecoveryRoutes(pool, routes, model.plan);
      },
    };
  }
  // A terminally failed operation settles without acceptance. So does a
  // rollout whose sync step never finished when Argo's operation stopped on
  // an Application that is still OutOfSync for a real modification: routing
  // never started, and Delivery did not accept the release. A retire-host
  // keeps the owned-sync rule (AI-792): a Succeeded operation must be Synced,
  // or OutOfSync only because obsolete resources await pruning. A sync that
  // landed after its executor stopped still settles as an owned sync below.
  if (
    model?.failedSync === true &&
    (failedOperation(before) ||
      (pool.workerOperation === "rollout" && executorStoppedUnsynced(before)))
  ) {
    const failed = await classifyFailedSync(context, pool, effects, {
      model,
      name,
      before,
    });
    return {
      ...failed,
      note: "",
      checkRoutes: (routes: CompleteWorkerRecovery["routes"]) => {
        requireRecoveryRoutes(pool, routes, undefined);
        failed.checkRoutes(routes);
      },
    };
  }
  const unappliedBootstrap =
    model === null && unappliedBootstrapIntent(detail, before);
  const operated =
    model?.synced ??
    (!unappliedBootstrap &&
      detail.stages.some((stage) =>
        ["reconcile", "worker-host-bootstrap"].includes(stage.key),
      ));
  recoverySync(before, operated);
  const owned = operated ? ownedRecoveryArgo(before, detail, model) : undefined;
  let source: "prior" | "written" | "failed-sync" | "unaccepted-sync" = "prior";
  if (owned !== undefined) {
    requireLegacyWorkerCoverage(
      await effects.resources(name, "Deployment"),
      pool,
    );
    verifyWorkerPoolPods(await effects.resources(name, "Pod"), pool);
  } else if (model === null)
    await requireUnappliedWorkerHosts(context, pool, effects, before);
  else {
    source = requireUnsyncedModelSource(before, detail, model);
    await requireOriginalHosts(context, pool, effects, name);
  }
  return {
    unappliedBootstrap,
    operated,
    owned,
    source,
    receipt: owned?.receipt,
    note: "",
    checkRoutes: (routes: CompleteWorkerRecovery["routes"]) => {
      requireRecoveryRoutes(pool, routes, model?.plan);
    },
    sync: (raw: unknown) => recoverySync(raw, operated),
  };
}

/** Stable routing to retained hosts, and to a model rollout's recorded plan. */
function requireRecoveryRoutes(
  pool: WorkerPoolSnapshot,
  routes: CompleteWorkerRecovery["routes"],
  plan: Parameters<typeof requirePlannedRecoveryRoutes>[0] | undefined,
) {
  requireStableRecoveryRoutes(pool, routes);
  if (plan !== undefined) requirePlannedRecoveryRoutes(plan, routes);
}

/** Read-only proof, independent of Activity Context; operator and Workflow use exactly this verifier. */
export async function proveSettledWorkerRecovery(
  context: WorkerRecoveryContext,
  effects: WorkerRecoveryEffects,
  now: () => Date = () => new Date(),
): Promise<CompleteWorkerRecovery> {
  const detail = context.deployment;
  const pool = deliveryWorkerPool(detail);
  if (
    pool === undefined ||
    !["failed", "canceled"].includes(detail.deployment.status) ||
    !detail.deployment.recoveryRequired ||
    detail.environment.activeDeploymentId !== detail.deployment.id
  )
    throw refused(
      "Worker recovery does not hold the exact failed deployment identity",
    );
  const workflowId = await effects.workflowClosed(detail.deployment.id);
  const jobs = await effects.terminalJobs(context);
  // A model deployment is classified by its frozen recipe, a v1 one by its pipeline.
  const model = modelWorkerRecovery(detail);
  const name =
    model?.application ?? deliverySelection(detail).selection.application;
  const application = encodeURIComponent(name);
  const before = await effects.readApplication(application);
  const classified = await classifyRecovery(context, pool, effects, {
    model,
    name,
    before,
  });
  const { unappliedBootstrap, operated, owned, source } = classified;
  const beforeSync = classified.sync(before);
  const observed =
    operated ||
    pool.workerOperation === "baseline" ||
    ((source === "failed-sync" || source === "unaccepted-sync") &&
      pool.workerOperation === "retire")
      ? pool
      : unappliedWorkerPool(pool, detail.deployment.id);
  await effects.pollers(observed);
  const routes = await effects.routes(pool);
  if (JSON.stringify(routes) !== JSON.stringify(await effects.routes(pool)))
    throw new Error("Recovery routing changed during proof");
  classified.checkRoutes(routes);
  const after = await effects.readApplication(application);
  const afterSync = classified.sync(after);
  if (workerSourceFingerprint(before) !== workerSourceFingerprint(after))
    throw new Error("Application changed during recovery proof");
  if (unappliedBootstrap) {
    await recheckUnappliedBootstrap(context, pool, effects, {
      application: after,
      pool: observed,
      workflowId,
      jobs,
      routes,
    });
  }
  if (
    owned !== undefined &&
    verifyPrunePendingArgoRelease(after, owned.expected, owned.request)
      .operationId !== owned.receipt
  )
    throw new Error("Owned operation changed during recovery proof");
  const receipt = classified.receipt ?? workflowId;
  return CompleteWorkerRecoverySchema.parse({
    expectedEnvironmentGeneration: context.intent.expectedEnvironmentGeneration,
    snapshotFingerprint: context.intent.snapshotFingerprint,
    poolFingerprint: context.intent.poolFingerprint,
    observedAt: now().toISOString(),
    routes,
    evidence: [
      ...jobs,
      ...(unappliedBootstrap
        ? [
            {
              kind: "reconciliation" as const,
              operationId: deliveryOperationId(
                `${detail.deployment.id}:worker-bootstrap`,
              ),
              summary:
                "Recorded bootstrap intent retained; unchanged original source, hosts, terminal jobs and stable routing independently verified without inferring a native operation",
            },
          ]
        : []),
      {
        kind: "reconciliation",
        operationId: receipt,
        summary: `Independently settled failed release; source Workflow ${workflowId} closed, Argo comparison ${beforeSync}/${afterSync}, no acceptance inferred${settledNote(source)}${classified.note}`,
      },
      {
        kind: "runtime",
        operationId: receipt,
        summary:
          "Exact live host digests, all served pollers, stable routing and unchanged Argo source verified",
      },
    ],
  });
}
