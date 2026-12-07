import { z } from "zod";
import type {
  CompleteWorkerRecovery,
  WorkerPoolSnapshot,
  WorkerRecoveryContext,
} from "@shepherdjerred/delivery/contract";
import { verifyWorkerBaselinePods } from "./worker-hosts.ts";
import { isPruneOnlyOutOfSync } from "#lib/delivery/argocd-proof.ts";
import {
  requireFailedOwnedSync,
  type ModelWorkerRecovery,
} from "./worker-recovery-model.ts";

const StableArgo = z.object({
  operation: z.null().optional(),
  status: z.object({
    sync: z.object({ status: z.enum(["Synced", "OutOfSync"]) }),
    health: z.object({ status: z.literal("Healthy") }),
    operationState: z.object({ phase: z.literal("Succeeded") }).nullish(),
  }),
});

/**
 * Verifies the Application is quiescent and healthy. Operated recoveries
 * require a Succeeded Argo operation and Synced (or prune-only OutOfSync)
 * comparison; unsynced recoveries allow an Application freshly created by
 * apply-safety with no Argo operation yet.
 */
export function recoverySync(raw: unknown, operated: boolean) {
  const { status } = StableArgo.parse(raw);
  if (operated && status.operationState == null)
    throw new Error(
      "Operated worker recovery requires a Succeeded Argo operation",
    );
  if (operated && status.sync.status !== "Synced" && !isPruneOnlyOutOfSync(raw))
    throw new Error("Operated worker recovery requires a Synced Application");
  return status.sync.status;
}

/**
 * Whether a rollout's candidate was not already live in the persisted pool
 * before this deployment: either newly introduced by this deployment, or
 * previously retired (`replicas === 0`) and only scaled back up by this
 * deployment. A rollout reusing an already-live candidate legitimately leaves
 * that candidate serving pods, pollers, and routing before sync (AI-1388).
 */
export function rolloutCandidateWasNotLive(
  context: WorkerRecoveryContext,
  pool: WorkerPoolSnapshot,
): boolean {
  if (pool.workerOperation !== "rollout") return false;
  const deploymentId = context.deployment.deployment.id;
  const candidate = pool.versions.find(
    (worker) => worker.buildId === pool.candidateBuildId,
  );
  if (
    candidate === undefined ||
    candidate.introducedByDeploymentId === deploymentId
  )
    return true;
  const persisted = context.pool.versions.find(
    (worker) => worker.buildId === pool.candidateBuildId,
  );
  return persisted === undefined || persisted.replicas === 0;
}

/** The read-only effects this proof needs, a subset of the worker recovery effects. */
type HostEffects = {
  resources: (application: string, kind: "Pod") => Promise<unknown[]>;
  noCandidateReferences: (pool: WorkerPoolSnapshot) => Promise<void>;
};

/**
 * A model sync that failed before any routing step: a rollout candidate host
 * may exist but serves nothing and no execution references it, while every
 * retained host still runs its exact image.
 */
async function requireUnroutedCandidateHosts(
  context: WorkerRecoveryContext,
  pool: WorkerPoolSnapshot,
  effects: HostEffects,
  application: string,
) {
  if (rolloutCandidateWasNotLive(context, pool)) {
    await effects.noCandidateReferences(pool);
  }
  verifyWorkerBaselinePods(
    await effects.resources(application, "Pod"),
    pool.workerOperation === "retire"
      ? pool
      : {
          ...pool,
          versions: pool.versions.filter(
            (worker) =>
              worker.introducedByDeploymentId !==
              context.deployment.deployment.id,
          ),
        },
  );
}

function requireCandidateUnrouted(
  pool: WorkerPoolSnapshot,
  routes: CompleteWorkerRecovery["routes"],
) {
  if (routes.some((route) => route.currentBuildId === pool.candidateBuildId))
    throw new Error("A failed worker sync's candidate owns current routing");
}

export function failedOperation(raw: unknown): boolean {
  const phase = z
    .object({
      status: z.object({
        operationState: z.object({ phase: z.string() }).optional(),
      }),
    })
    .safeParse(raw);
  return (
    phase.success &&
    ["Failed", "Error"].includes(phase.data.status.operationState?.phase ?? "")
  );
}

/**
 * The executor never finished the sync step, Argo's operation has stopped,
 * and the Application is OutOfSync for a reason other than prune-pending
 * resources. Delivery did not accept the release. A Synced application, or
 * one whose only drift is prune-pending, stays on the owned-sync path.
 */
export function executorStoppedUnsynced(raw: unknown): boolean {
  const parsed = z
    .object({
      status: z.object({
        sync: z.object({ status: z.string() }),
        operationState: z.object({ phase: z.string() }).optional(),
      }),
    })
    .safeParse(raw);
  return (
    parsed.success &&
    parsed.data.status.operationState?.phase === "Succeeded" &&
    parsed.data.status.sync.status === "OutOfSync" &&
    !isPruneOnlyOutOfSync(raw)
  );
}

/** The failed owned sync's classification: no operation, no legacy coverage, its own sync reading. */
export async function classifyFailedSync(
  context: WorkerRecoveryContext,
  pool: WorkerPoolSnapshot,
  effects: HostEffects,
  target: { model: ModelWorkerRecovery; name: string; before: unknown },
) {
  const detail = context.deployment;
  const owned = requireFailedOwnedSync(target.before, detail, target.model);
  await requireUnroutedCandidateHosts(context, pool, effects, target.name);
  return {
    unappliedBootstrap: false,
    operated: false,
    owned: undefined,
    source: owned.unaccepted
      ? ("unaccepted-sync" as const)
      : ("failed-sync" as const),
    receipt: owned.receipt,
    checkRoutes: (routes: CompleteWorkerRecovery["routes"]) => {
      if (rolloutCandidateWasNotLive(context, pool)) {
        requireCandidateUnrouted(pool, routes);
      }
    },
    sync: (raw: unknown) => {
      const observed = requireFailedOwnedSync(raw, detail, target.model);
      if (observed.receipt !== owned.receipt)
        throw new Error("Failed worker sync changed during recovery proof");
      return observed.sync;
    },
  };
}

export function settledNote(
  source: "prior" | "written" | "failed-sync" | "unaccepted-sync",
) {
  if (source === "written")
    return "; the unsynced candidate body stays for the next deployment to replace";
  if (source === "unaccepted-sync")
    return "; the owned sync finished without acceptance, the application is still OutOfSync, the candidate is unrouted and unreferenced, and its body stays for the next deployment to replace";
  return source === "failed-sync"
    ? "; the owned sync failed before any routing step, the candidate is unrouted and unreferenced, and its body stays for the next deployment to replace"
    : "";
}
