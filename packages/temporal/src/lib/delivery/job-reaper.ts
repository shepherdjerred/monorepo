import { ApiException, type V1Job } from "@kubernetes/client-node";
import { z } from "zod";

export const DELIVERY_REQUEST_ANNOTATION =
  "delivery.shepherdjerred.com/request";
export const DELIVERY_WORKER_JOBS_NAMESPACE = "delivery-worker-jobs";
export const DELIVERY_PLATFORM_JOBS_NAMESPACE = "delivery-platform-jobs";
export const DELIVERY_IMAGE_REFRESH_JOBS_NAMESPACE =
  "delivery-image-refresh-jobs";
export const MAX_CANDIDATES_PER_SWEEP = 100;

const TERMINAL_DEPLOYMENT_STATUSES = new Set([
  "succeeded",
  "failed",
  "canceled",
]);
const SETTLED_INTENT_STATES = new Set(["succeeded", "failed"]);
const TERMINAL_IMAGE_REFRESH_INTENT_STATES = new Set([
  "succeeded",
  "failed",
  "canceled",
  "superseded",
]);

export type DeliveryJobReaperNamespace =
  | typeof DELIVERY_WORKER_JOBS_NAMESPACE
  | typeof DELIVERY_PLATFORM_JOBS_NAMESPACE
  | typeof DELIVERY_IMAGE_REFRESH_JOBS_NAMESPACE;

export type TerminalDeliveryJobCandidate = {
  name: string;
  namespace: DeliveryJobReaperNamespace;
  uid: string | undefined;
  deploymentId: string;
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
    propagationPolicy?: string;
    body?: { preconditions?: { uid?: string } };
  }) => Promise<unknown>;
};

export type DeliveryJobReaperDependencies = {
  namespace: DeliveryJobReaperNamespace;
  jobs: DeliveryJobReaperKubernetesClient;
  inspectDeployment: (deploymentId: string) => Promise<unknown>;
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

const SettledImageRefreshIntentSchema = z.object({
  id: z.string().min(1),
  state: z.string().min(1),
});

const RecoveryIntentInspectionSchema = z.object({
  outcome: z.string().optional(),
  status: z.string().optional(),
  settledAt: z.string().nullable().optional(),
  barrier: z.unknown().optional(),
  dispatchBarrier: z.unknown().optional(),
  barrierRestoredAt: z.string().nullable().optional(),
});

const SettledDeploymentInspectionSchema = z.object({
  deployment: z.object({
    id: z.string().min(1),
    status: z.string().min(1),
    recoveryRequired: z.boolean(),
    handoffAt: z.string().nullable().optional(),
  }),
  environment: z
    .object({
      activeDeploymentId: z.string().nullable(),
    })
    .optional(),
  recoveryIntents: z.array(RecoveryIntentInspectionSchema),
  contentRecoveries: z.array(RecoveryIntentInspectionSchema).default([]),
  platformRecoveries: z.array(RecoveryIntentInspectionSchema).default([]),
});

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
    sortTimestampMs,
  };
}

function isRecoveryIntentSettled(
  intent: z.infer<typeof RecoveryIntentInspectionSchema>,
): boolean {
  if (intent.outcome === "pending" || intent.status === "pending") {
    return false;
  }
  const hasState = intent.outcome !== undefined || intent.status !== undefined;
  if (!hasState) {
    return false;
  }
  if (
    intent.outcome !== undefined &&
    !SETTLED_INTENT_STATES.has(intent.outcome)
  ) {
    return false;
  }
  if (
    intent.status !== undefined &&
    !SETTLED_INTENT_STATES.has(intent.status)
  ) {
    return false;
  }
  if (intent.outcome !== undefined && intent.settledAt === null) {
    return false;
  }
  const hasBarrier =
    (intent.dispatchBarrier !== undefined && intent.dispatchBarrier !== null) ||
    (intent.barrier !== undefined && intent.barrier !== null);
  return !hasBarrier || (intent.barrierRestoredAt ?? null) !== null;
}

/**
 * Fail-closed settlement check against `GET /api/v1/deployments/:id`.
 * Any schema mismatch, non-terminal deployment, `recoveryRequired: true`,
 * active/handoff state, pending recovery intent, or unrestored barrier returns `false`.
 */
export function isDeploymentSettledForJobReap(
  deploymentId: string,
  rawDetail: unknown,
): boolean {
  const parsed = SettledDeploymentInspectionSchema.safeParse(rawDetail);
  if (!parsed.success) {
    return false;
  }
  const { deployment, environment } = parsed.data;
  if (
    deployment.id !== deploymentId ||
    !TERMINAL_DEPLOYMENT_STATUSES.has(deployment.status) ||
    deployment.recoveryRequired ||
    (deployment.handoffAt ?? null) !== null ||
    environment?.activeDeploymentId === deploymentId
  ) {
    return false;
  }
  const allIntents = [
    ...parsed.data.recoveryIntents,
    ...parsed.data.contentRecoveries,
    ...parsed.data.platformRecoveries,
  ];
  return allIntents.every((intent) => isRecoveryIntentSettled(intent));
}

/**
 * Fail-closed settlement check against `GET /api/v1/image-refresh/intents/:id`.
 * Only terminal settled states (`succeeded`, `failed`, `canceled`, `superseded`)
 * allow reaping; `requested`, `bound`, mismatched IDs, or invalid payloads
 * return `false`.
 */
export function isImageRefreshIntentSettledForJobReap(
  intentId: string,
  rawDetail: unknown,
): boolean {
  const parsed = SettledImageRefreshIntentSchema.safeParse(rawDetail);
  if (!parsed.success) {
    return false;
  }
  return (
    parsed.data.id === intentId &&
    TERMINAL_IMAGE_REFRESH_INTENT_STATES.has(parsed.data.state)
  );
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
  isSettled: (requestId: string) => Promise<boolean>,
  requestId: string,
): Promise<boolean> {
  try {
    return await isSettled(requestId);
  } catch {
    return false;
  }
}

async function reapSettledJobsInNamespace(options: {
  namespace: DeliveryJobReaperNamespace;
  jobs: DeliveryJobReaperKubernetesClient;
  isSettled: (requestId: string) => Promise<boolean>;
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

  const settlementByRequest = new Map<string, Promise<boolean>>();
  const checkSettled = (requestId: string): Promise<boolean> => {
    const cached = settlementByRequest.get(requestId);
    if (cached !== undefined) {
      return cached;
    }
    const pending = checkSettledSafely(options.isSettled, requestId);
    settlementByRequest.set(requestId, pending);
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
    if (!(await checkSettled(candidate.deploymentId))) {
      skippedUnsettled += 1;
      continue;
    }
    try {
      await options.jobs.deleteNamespacedJob({
        namespace,
        name: candidate.name,
        propagationPolicy: "Background",
        ...(candidate.uid === undefined
          ? {}
          : { body: { preconditions: { uid: candidate.uid } } }),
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
  return await reapSettledJobsInNamespace({
    namespace: options.namespace,
    jobs: options.jobs,
    isSettled: async (deploymentId) => {
      const detail = await options.inspectDeployment(deploymentId);
      return isDeploymentSettledForJobReap(deploymentId, detail);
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
    isSettled: async (intentId) => {
      const detail = await options.inspectIntent(intentId);
      return isImageRefreshIntentSettledForJobReap(intentId, detail);
    },
    heartbeat: options.heartbeat,
    signal: options.signal,
    maxCandidates: options.maxCandidates,
    sweepIndex: options.sweepIndex,
    ignoreMissingNamespace: options.ignoreMissingNamespace,
  });
}
