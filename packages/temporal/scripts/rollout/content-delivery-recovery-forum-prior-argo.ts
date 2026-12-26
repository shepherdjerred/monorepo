import type { CoreV1Api, KubeConfig } from "@kubernetes/client-node";
import type {
  ContentRecoveryContext,
  ContentRecoveryNativeReceipt,
  DeploymentDetail,
} from "@shepherdjerred/delivery/contract";
import { canonicalJson } from "homelab/scripts/canonical-json.ts";
import { z } from "zod";
import { argoApplicationRequest } from "#lib/delivery/argo-client.ts";
import { deliveryRequest } from "#lib/delivery/client.ts";
import {
  assertNoOtherForumWriter,
  forumJobFingerprint,
  forumRecoveryChild,
  originalForumRecoveryJob,
} from "#lib/delivery/content-recovery/forum-jobs.ts";
import {
  proveContentNativeJobs,
  type ContentNativeReader,
} from "#lib/delivery/content-recovery/native-proof.ts";
import type { ContentOperatorAction } from "#lib/delivery/content-recovery/request.ts";
import type { renderApplication } from "#lib/delivery/model/application.ts";
import { requireRenderedSource } from "#lib/delivery/model/application-proof.ts";
import { deliveryOperationId } from "#lib/delivery/selection.ts";
import type { RolloutCommandRunner } from "#lib/worker-deployment-proofs.ts";
import { proveForumSyncNeverRequested } from "./content-delivery-recovery-forum-prior-unrequested.ts";

export type CandidateJobOutcome = "failed" | "absent";

type ForumArgoTarget = {
  namespace: string;
  job: string;
  application: ReturnType<typeof renderApplication>;
};

const ArgoSyncResource = z.object({
  kind: z.string(),
  namespace: z.string().optional(),
  name: z.string(),
  status: z.string().optional(),
  hookPhase: z.string().optional(),
});

const ArgoHistory = z.object({
  metadata: z.object({ uid: z.string().min(1) }),
  operation: z.null().optional(),
  status: z.object({
    history: z.array(
      z.object({ id: z.int(), revision: z.string(), source: z.json() }),
    ),
    operationState: z.object({
      phase: z.literal("Failed"),
      operation: z.object({
        info: z.array(z.object({ name: z.string(), value: z.string() })),
      }),
      syncResult: z.object({
        revision: z.string(),
        resources: z.array(ArgoSyncResource).default([]),
      }),
    }),
  }),
});

export function isKubernetesNotFound(error: unknown): boolean {
  return z.object({ code: z.literal(404) }).safeParse(error).success;
}

function classifyCandidateJobOutcome(
  resources: readonly z.infer<typeof ArgoSyncResource>[],
  namespace: string,
  jobName: string,
): CandidateJobOutcome | null {
  const namespaceJobs = resources.filter(
    (resource) =>
      resource.kind === "Job" &&
      (resource.namespace === namespace || resource.namespace === undefined) &&
      // An earlier release's Job that awaits pruning; this sync never ran it.
      (resource.name === jobName || resource.status !== "PruneSkipped"),
  );
  if (namespaceJobs.length === 0) return "absent";
  const single = namespaceJobs[0];
  if (
    namespaceJobs.length === 1 &&
    single?.namespace === namespace &&
    single.name === jobName &&
    single.hookPhase === "Failed"
  )
    return "failed";
  return null;
}

export async function verifyForumPriorArgo(
  current: ForumArgoTarget,
  prior: ForumArgoTarget,
  selection: { failed: DeploymentDetail; prior: DeploymentDetail },
): Promise<{
  uid: string;
  priorHistoryId: number;
  /** The failed owned operation, or the prior one when no sync was requested. */
  operation: string;
  candidateJobOutcome: CandidateJobOutcome;
}> {
  const raw = await argoApplicationRequest(current.namespace);
  requireRenderedSource(raw, current.application);
  const unrequested = proveForumSyncNeverRequested(
    raw,
    current,
    prior,
    selection,
  );
  if (unrequested !== null)
    return { ...unrequested, candidateJobOutcome: "absent" };
  const observed = ArgoHistory.parse(raw);
  const state = observed.status.operationState;
  const requests = state.operation.info.filter(
    ({ name }) => name === "ci.sjer.red/request-id",
  );
  const operations = state.operation.info.filter(
    ({ name }) => name === "ci.sjer.red/operation-id",
  );
  const last = observed.status.history.at(-1);
  const candidateJobOutcome = classifyCandidateJobOutcome(
    state.syncResult.resources,
    current.namespace,
    current.job,
  );
  if (
    candidateJobOutcome === null ||
    requests.length !== 1 ||
    requests[0]?.value !==
      deliveryOperationId(selection.failed.deployment.id) ||
    operations.length !== 1 ||
    state.syncResult.revision !== current.application.revision ||
    last?.revision !== prior.application.revision ||
    canonicalJson(last.source) !== canonicalJson(prior.application.source)
  )
    throw new Error(
      "Forum Argo history differs from the exact failed and previously accepted releases",
    );
  return {
    uid: observed.metadata.uid,
    priorHistoryId: last.id,
    operation: z.uuid().parse(operations[0]?.value),
    candidateJobOutcome,
  };
}

export async function requireAbsentCandidateJob(
  read: ContentNativeReader,
  namespace: string,
  jobName: string,
): Promise<void> {
  let exists = false;
  try {
    await read.job(namespace, jobName);
    exists = true;
  } catch (error) {
    if (!isKubernetesNotFound(error)) throw error;
  }
  if (exists)
    throw new Error(
      "Forum candidate release Job still exists in Kubernetes; inspect or reject the active or retained Job before settling to prior",
    );
  const pods = await read.pods(namespace, jobName);
  if (pods.length > 0)
    throw new Error("Forum candidate release Job still has Pods in Kubernetes");
}

export async function requireNoActiveForumWriters(
  core: CoreV1Api,
  namespace: string,
): Promise<void> {
  const writers = await core.listNamespacedPod({
    namespace,
    labelSelector: "app=storm-forum,component=release",
    limit: 1000,
  });
  if ((writers.metadata?._continue ?? "") !== "")
    throw new Error("Forum writer history exceeds its inspection bound");
  assertNoOtherForumWriter(writers.items, "");
}

export async function verifyAbsentOrReapedForumJob(input: {
  context: ContentRecoveryContext;
  namespace: string;
  candidateJobName: string;
  original?: ContentRecoveryNativeReceipt["receipt"];
  read: ContentNativeReader;
  core: CoreV1Api;
  argoCandidateJob: CandidateJobOutcome | undefined;
}): Promise<void> {
  const { context, namespace, candidateJobName, original, read, core } = input;
  if (original === undefined) {
    if (
      input.argoCandidateJob !== "absent" &&
      input.argoCandidateJob !== "failed"
    )
      throw new Error(
        "Forum prior recovery requires an unambiguous original and at most one unacknowledged repair",
      );
    await requireAbsentCandidateJob(read, namespace, candidateJobName);
    await requireNoActiveForumWriters(core, namespace);
    return;
  }
  if (input.argoCandidateJob !== "failed")
    throw new Error(
      "Reaped Forum release Job requires exact Argo Failed hookPhase proof",
    );
  const terminal = await proveContentNativeJobs(context, read);
  const entry = terminal[0];
  if (terminal.length !== 1 || entry?.status !== "Deleted" || !entry.podsAbsent)
    throw new Error(
      "Reaped Forum release Job must have zero remaining Pods in Kubernetes",
    );
  if (candidateJobName !== original.name)
    await requireAbsentCandidateJob(read, namespace, candidateJobName);
  await requireNoActiveForumWriters(core, namespace);
}

const INVALID_RECEIPTS =
  "Forum prior recovery requires an unambiguous original and at most one unacknowledged repair";

export function parseForumReceipts(context: ContentRecoveryContext) {
  const historical = context.recoveryHistory.filter(
    ({ id }) => id !== context.intent.id,
  );
  const receipts = context.intent.nativeReceipts;
  if (
    receipts.length > 2 ||
    historical.some(({ nativeReceipts }) => nativeReceipts.length > 0)
  )
    throw new Error(INVALID_RECEIPTS);
  const [original, repair] = receipts;
  if (
    receipts.length > 0 &&
    (original?.action !== "original" ||
      (repair !== undefined && repair.action !== "repair"))
  )
    throw new Error(INVALID_RECEIPTS);
  return { receipts, original, repair };
}

export async function requireForumRepairSpec(input: {
  read: ContentNativeReader;
  checked: Awaited<ReturnType<typeof originalForumRecoveryJob>>;
  intentId: string;
  receipt: ContentRecoveryNativeReceipt["receipt"];
}): Promise<void> {
  const { read, checked, intentId, receipt } = input;
  const child = forumRecoveryChild({
    ...checked,
    intentId,
    action: "repair",
    attempt: 1,
  });
  const actual = await read.job(receipt.namespace, receipt.name);
  if (
    child.metadata?.name !== receipt.name ||
    child.metadata.namespace !== receipt.namespace ||
    canonicalJson(child.metadata.annotations) !==
      canonicalJson(actual.metadata?.annotations) ||
    forumJobFingerprint(child) !== receipt.specFingerprint
  )
    throw new Error(
      "Forum repair did not run the exact original with the plain recovery ABI",
    );
}

export async function loadOriginalOrVerifyReaped(input: {
  context: ContentRecoveryContext;
  namespace: string;
  candidateJobName: string;
  original: ContentRecoveryNativeReceipt["receipt"];
  hasRepair: boolean;
  config: KubeConfig;
  command: RolloutCommandRunner;
  read: ContentNativeReader;
  core: CoreV1Api;
  argoCandidateJob: CandidateJobOutcome | undefined;
}): Promise<Awaited<ReturnType<typeof originalForumRecoveryJob>> | undefined> {
  try {
    return await originalForumRecoveryJob(
      input.context,
      input.config,
      input.command,
    );
  } catch (error) {
    if (!isKubernetesNotFound(error) || input.hasRepair) throw error;
    await verifyAbsentOrReapedForumJob({
      context: input.context,
      namespace: input.namespace,
      candidateJobName: input.candidateJobName,
      original: input.original,
      read: input.read,
      core: input.core,
      argoCandidateJob: input.argoCandidateJob,
    });
    return undefined;
  }
}

export async function checkpointOriginalForumReceipt(input: {
  base: string;
  action: ContentOperatorAction;
  context: ContentRecoveryContext;
  kubernetes: KubeConfig;
  command: RolloutCommandRunner;
}): Promise<void> {
  let original: Awaited<ReturnType<typeof originalForumRecoveryJob>>;
  try {
    original = await originalForumRecoveryJob(
      input.context,
      input.kubernetes,
      input.command,
    );
  } catch (error) {
    if (input.action === "inspect-prior" && isKubernetesNotFound(error)) return;
    throw error;
  }
  await deliveryRequest(`${input.base}/native`, z.unknown(), {
    action: "original",
    receipt: original.receipt,
  });
}
