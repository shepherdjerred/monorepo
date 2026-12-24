import { ApiException, type V1Job } from "@kubernetes/client-node";
import { z } from "zod";
import {
  isDeploymentSettledForJobReap,
  isImageRefreshIntentSettledForJobReap,
  settledPlatformRecoveryDeploymentId,
} from "./job-reaper/settlement.ts";

export const DELIVERY_REQUEST_ANNOTATION =
  "delivery.shepherdjerred.com/request";
export const DELIVERY_WORKER_JOBS_NAMESPACE = "delivery-worker-jobs";
export const DELIVERY_PLATFORM_JOBS_NAMESPACE = "delivery-platform-jobs";
export const DELIVERY_IMAGE_REFRESH_JOBS_NAMESPACE =
  "delivery-image-refresh-jobs";
export const DELIVERY_RECOVERY_INSPECTOR_SERVICE_ACCOUNT =
  "delivery-recovery-inspector";
export const MAX_CANDIDATES_PER_SWEEP = 100;

export type DeliveryJobReaperNamespace =
  | typeof DELIVERY_WORKER_JOBS_NAMESPACE
  | typeof DELIVERY_PLATFORM_JOBS_NAMESPACE
  | typeof DELIVERY_IMAGE_REFRESH_JOBS_NAMESPACE;

export type DeliveryJobCandidateKind = "deployment" | "platform-recovery";

export type TerminalDeliveryJobCandidate = {
  name: string;
  namespace: DeliveryJobReaperNamespace;
  uid: string | undefined;
  deploymentId: string;
  kind: DeliveryJobCandidateKind;
  sortTimestampMs: number;
};

export type DeliveryJobReapResult = {
  namespace: DeliveryJobReaperNamespace;
  scanned: number;
  candidates: number;
  deleted: string[];
  skippedUnsettled: number;
};

export type DeliveryJobReaperKubernetesClient = {
  listNamespacedJob: (param: {
    namespace: string;
  }) => Promise<{ items: V1Job[] }>;
  deleteNamespacedJob: (param: {
    namespace: string;
    name: string;
    body: { propagationPolicy: string; preconditions?: { uid: string } };
  }) => Promise<unknown>;
};

export type DeliveryJobReaperDependencies = {
  namespace: DeliveryJobReaperNamespace;
  jobs: DeliveryJobReaperKubernetesClient;
  inspectDeployment: (deploymentId: string) => Promise<unknown>;
  inspectPlatformRecovery?: (intentId: string) => Promise<unknown>;
  heartbeat?: (detail: unknown) => void;
  signal?: AbortSignal;
  maxCandidates?: number;
  sweepIndex?: number;
};

export type ImageRefreshJobReaperDependencies = {
  jobs: DeliveryJobReaperKubernetesClient;
  inspectIntent: (intentId: string) => Promise<unknown>;
  heartbeat?: (detail: unknown) => void;
  signal?: AbortSignal;
  maxCandidates?: number;
  sweepIndex?: number;
  ignoreMissingNamespace?: boolean;
};

function parseTimestampMs(
  value: Date | string | undefined,
): number | undefined {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.getTime() : undefined;
  }
  if (typeof value === "string" && value.length > 0) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function isTerminalJobConditionPresent(job: V1Job): boolean {
  return (
    job.status?.conditions?.some(
      (condition) =>
        (condition.type === "Complete" || condition.type === "Failed") &&
        condition.status === "True",
    ) === true
  );
}

function classifyDeliveryJobKind(
  job: V1Job,
  expectedNamespace: DeliveryJobReaperNamespace,
): DeliveryJobCandidateKind {
  return expectedNamespace === DELIVERY_PLATFORM_JOBS_NAMESPACE &&
    job.spec?.template.spec?.serviceAccountName ===
      DELIVERY_RECOVERY_INSPECTOR_SERVICE_ACCOUNT
    ? "platform-recovery"
    : "deployment";
}

/**
 * Selects only terminal (`Complete` or `Failed`, `active === 0`), non-deleting
 * Jobs in `expectedNamespace` carrying a non-empty `delivery.shepherdjerred.com/request`
 * annotation. Kueue-suspended or unannotated Jobs return `undefined`.
 */
export function classifyDeliveryJobCandidate(
  job: V1Job,
  expectedNamespace: DeliveryJobReaperNamespace,
): TerminalDeliveryJobCandidate | undefined {
  const metadata = job.metadata;
  const name = metadata?.name;
  const deploymentId = metadata?.annotations?.[DELIVERY_REQUEST_ANNOTATION];
  const activeCount = job.status?.active ?? 0;
  const hasName = name !== undefined && name.length > 0;
  const isDeleting = metadata?.deletionTimestamp !== undefined;
  const hasDeploymentId =
    typeof deploymentId === "string" && deploymentId.trim().length > 0;
  if (
    !hasName ||
    isDeleting ||
    activeCount !== 0 ||
    !hasDeploymentId ||
    metadata?.namespace !== expectedNamespace ||
    !isTerminalJobConditionPresent(job)
  ) {
    return undefined;
  }
  const sortTimestampMs =
    parseTimestampMs(job.status?.completionTime) ??
    parseTimestampMs(metadata.creationTimestamp) ??
    Number.MAX_SAFE_INTEGER;
  return {
    name,
    namespace: expectedNamespace,
    uid: metadata.uid,
    deploymentId,
    kind: classifyDeliveryJobKind(job, expectedNamespace),
    sortTimestampMs,
  };
}

function httpStatusCode(error: unknown): number | undefined {
  return error instanceof ApiException
    ? error.code
    : z.object({ code: z.number() }).safeParse(error).data?.code;
}

function selectSweepWindow<T>(
  sorted: readonly T[],
  maxCandidates: number,
  sweepIndex: number,
): T[] {
  if (sorted.length <= maxCandidates) {
    return [...sorted];
  }
  const normalizedSweep = Math.abs(Math.trunc(sweepIndex));
  const offset = (normalizedSweep * maxCandidates) % sorted.length;
  return [...sorted.slice(offset), ...sorted.slice(0, offset)].slice(
    0,
    maxCandidates,
  );
}

async function listJobsForReap(
  jobs: DeliveryJobReaperKubernetesClient,
  namespace: DeliveryJobReaperNamespace,
  ignoreMissingNamespace: boolean | undefined,
): Promise<V1Job[] | undefined> {
  try {
    const listed = await jobs.listNamespacedJob({ namespace });
    return listed.items;
  } catch (error: unknown) {
    const code = httpStatusCode(error);
    if (ignoreMissingNamespace === true && (code === 403 || code === 404)) {
      return undefined;
    }
    throw error;
  }
}

async function checkSettledSafely(
  isSettled: (candidate: TerminalDeliveryJobCandidate) => Promise<boolean>,
  candidate: TerminalDeliveryJobCandidate,
): Promise<boolean> {
  try {
    return await isSettled(candidate);
  } catch {
    return false;
  }
}

async function reapSettledJobsInNamespace(options: {
  namespace: DeliveryJobReaperNamespace;
  jobs: DeliveryJobReaperKubernetesClient;
  isSettled: (candidate: TerminalDeliveryJobCandidate) => Promise<boolean>;
  heartbeat?: ((detail: unknown) => void) | undefined;
  signal?: AbortSignal | undefined;
  maxCandidates?: number | undefined;
  sweepIndex?: number | undefined;
  ignoreMissingNamespace?: boolean | undefined;
}): Promise<DeliveryJobReapResult> {
  const { namespace } = options;
  options.heartbeat?.({ phase: "list-jobs", namespace });
  const items = await listJobsForReap(
    options.jobs,
    namespace,
    options.ignoreMissingNamespace,
  );
  if (items === undefined) {
    return {
      namespace,
      scanned: 0,
      candidates: 0,
      deleted: [],
      skippedUnsettled: 0,
    };
  }
  const maxCandidates = options.maxCandidates ?? MAX_CANDIDATES_PER_SWEEP;
  const sweepIndex = options.sweepIndex ?? Math.floor(Date.now() / 60_000);
  const sortedCandidates = items
    .flatMap((job) => {
      const candidate = classifyDeliveryJobCandidate(job, namespace);
      return candidate === undefined ? [] : [candidate];
    })
    .toSorted(
      (left, right) =>
        left.sortTimestampMs - right.sortTimestampMs ||
        left.name.localeCompare(right.name),
    );
  const candidates = selectSweepWindow(
    sortedCandidates,
    maxCandidates,
    sweepIndex,
  );

  const settlementByCandidate = new Map<string, Promise<boolean>>();
  const checkSettled = (
    candidate: TerminalDeliveryJobCandidate,
  ): Promise<boolean> => {
    const cacheKey = `${candidate.kind}:${candidate.deploymentId}`;
    const cached = settlementByCandidate.get(cacheKey);
    if (cached !== undefined) {
      return cached;
    }
    const pending = checkSettledSafely(options.isSettled, candidate);
    settlementByCandidate.set(cacheKey, pending);
    return pending;
  };

  const deleted: string[] = [];
  let skippedUnsettled = 0;

  for (const candidate of candidates) {
    if (options.signal?.aborted === true) {
      options.signal.throwIfAborted();
    }
    options.heartbeat?.({
      phase: "inspect-job",
      namespace,
      job: candidate.name,
    });
    if (!(await checkSettled(candidate))) {
      skippedUnsettled += 1;
      continue;
    }
    try {
      await options.jobs.deleteNamespacedJob({
        namespace,
        name: candidate.name,
        // Kubernetes ignores query options once a delete has a body, and a Job
        // delete without a policy orphans its Pods. An orphan keeps its recycled
        // address, and the policy enforcer then drops the next Pod's traffic.
        body: {
          propagationPolicy: "Background",
          ...(candidate.uid === undefined
            ? {}
            : { preconditions: { uid: candidate.uid } }),
        },
      });
      deleted.push(candidate.name);
    } catch (error: unknown) {
      const code = httpStatusCode(error);
      if (code === 404 || code === 409) {
        continue;
      }
      throw error;
    }
  }

  return {
    namespace,
    scanned: items.length,
    candidates: candidates.length,
    deleted,
    skippedUnsettled,
  };
}

export async function reapSettledDeliveryJobs(
  options: DeliveryJobReaperDependencies,
): Promise<DeliveryJobReapResult> {
  const deploymentSettlements = new Map<string, Promise<boolean>>();
  const checkDeploymentSettled = (deploymentId: string): Promise<boolean> => {
    const cached = deploymentSettlements.get(deploymentId);
    if (cached !== undefined) {
      return cached;
    }
    const pending = (async () => {
      try {
        const detail = await options.inspectDeployment(deploymentId);
        return isDeploymentSettledForJobReap(deploymentId, detail);
      } catch {
        return false;
      }
    })();
    deploymentSettlements.set(deploymentId, pending);
    return pending;
  };

  return await reapSettledJobsInNamespace({
    namespace: options.namespace,
    jobs: options.jobs,
    isSettled: async (candidate) => {
      if (candidate.kind === "platform-recovery") {
        if (options.inspectPlatformRecovery === undefined) {
          return false;
        }
        const detail = await options.inspectPlatformRecovery(
          candidate.deploymentId,
        );
        const parentDeploymentId = settledPlatformRecoveryDeploymentId(
          candidate.deploymentId,
          detail,
        );
        if (parentDeploymentId === undefined) {
          return false;
        }
        return await checkDeploymentSettled(parentDeploymentId);
      }
      return await checkDeploymentSettled(candidate.deploymentId);
    },
    heartbeat: options.heartbeat,
    signal: options.signal,
    maxCandidates: options.maxCandidates,
    sweepIndex: options.sweepIndex,
  });
}

export async function reapSettledImageRefreshJobs(
  options: ImageRefreshJobReaperDependencies,
): Promise<DeliveryJobReapResult> {
  return await reapSettledJobsInNamespace({
    namespace: DELIVERY_IMAGE_REFRESH_JOBS_NAMESPACE,
    jobs: options.jobs,
    isSettled: async (candidate) => {
      const detail = await options.inspectIntent(candidate.deploymentId);
      return isImageRefreshIntentSettledForJobReap(
        candidate.deploymentId,
        detail,
      );
    },
    heartbeat: options.heartbeat,
    signal: options.signal,
    maxCandidates: options.maxCandidates,
    sweepIndex: options.sweepIndex,
    ignoreMissingNamespace: options.ignoreMissingNamespace,
  });
}
