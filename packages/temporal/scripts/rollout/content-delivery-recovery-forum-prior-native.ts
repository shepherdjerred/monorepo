import {
  CoreV1Api,
  type KubeConfig,
  type V1Container,
  type V1ContainerStatus,
  type V1Pod,
} from "@kubernetes/client-node";
import type {
  ArtifactVersion,
  ContentRecoveryContext,
  ContentRecoveryNativeReceipt,
} from "@shepherdjerred/delivery/contract";
import { forumNativeObservation as observer } from "@shepherdjerred/ops-model/forum/native-observation.ts";
import { canonicalJson } from "homelab/scripts/canonical-json.ts";
import { z } from "zod";
import {
  contentNativeReader,
  proveContentNativeJobs,
} from "#lib/delivery/content-recovery/native-proof.ts";
import { forumReleaseId } from "#lib/delivery/forum.ts";
import type { RolloutCommandRunner } from "#lib/worker-deployment-proofs.ts";
import {
  loadOriginalOrVerifyReaped,
  parseForumReceipts,
  requireForumRepairSpec,
  requireNoActiveForumWriters,
  verifyAbsentOrReapedForumJob,
  type CandidateJobOutcome,
} from "./content-delivery-recovery-forum-prior-argo.ts";

const Namespace = z.enum(observer.namespaces);
const MissingJournal =
  "Legacy Forum release has no native phase journal; inspect its retained original Job and use reviewed native repair, never remove markers or retry a migration blindly";
type Receipt = ContentRecoveryNativeReceipt["receipt"];
type ForumNativeRelease = {
  namespace: z.infer<typeof Namespace>;
  image: ArtifactVersion;
  bundle: ArtifactVersion;
  job?: string;
  argoCandidateJob?: CandidateJobOutcome;
};

export function forumRuntimeImageMatches(
  status: V1ContainerStatus | undefined,
  image: ArtifactVersion,
) {
  return [image.digest, ...image.runtimeDigests].some(
    (digest) => status?.imageID === `${image.uri}@${digest}`,
  );
}

function requireReviewedCommand(item: V1Container, image: ArtifactVersion) {
  if (
    item.image !== `${image.uri}@${image.digest}` ||
    canonicalJson(item.command) !==
      canonicalJson(["bun", "/opt/storm-forum/src/cli.ts", item.name]) ||
    (item.args?.length ?? 0) !== 0
  )
    throw new Error(
      "Forum Job process does not match the reviewed immutable command",
    );
}

function reviewedContainer(
  pod: V1Pod,
  container: "assemble" | "release",
  image: ArtifactVersion,
) {
  const assembling = container === "assemble";
  if (pod.spec === undefined || pod.status === undefined)
    throw new Error(
      "Forum Job Pod does not retain its specification and status",
    );
  const containers = assembling ? pod.spec.initContainers : pod.spec.containers;
  const statuses = assembling
    ? pod.status.initContainerStatuses
    : pod.status.containerStatuses;
  const item = containers?.[0];
  const status = statuses?.[0];
  if (
    containers?.length !== 1 ||
    statuses?.length !== 1 ||
    item?.name !== container ||
    status?.name !== container ||
    status.restartCount !== 0 ||
    status.lastState?.terminated !== undefined
  )
    throw new Error(
      "Forum Job does not have its reviewed single assembly and release process",
    );
  requireReviewedCommand(item, image);
  return status;
}

async function requireFailedPod(
  read: ReturnType<typeof contentNativeReader>,
  receipt: Receipt,
) {
  const pods = await read.pods(receipt.namespace, receipt.name);
  const pod = pods[0];
  if (
    pods.length !== 1 ||
    pod?.status?.phase !== "Failed" ||
    pod.metadata?.ownerReferences?.filter((owner) => owner.controller === true)
      .length !== 1 ||
    !pod.metadata.ownerReferences.some(
      (owner) =>
        owner.controller === true &&
        owner.kind === "Job" &&
        owner.uid === receipt.uid,
    )
  )
    throw new Error(
      "Forum receipt lacks its unique, retained terminal native Pod",
    );
  return pod;
}

async function logs(core: CoreV1Api, pod: V1Pod, container: string) {
  const result = await core.readNamespacedPodLog({
    namespace: Namespace.parse(pod.metadata?.namespace),
    name: z.string().min(1).parse(pod.metadata?.name),
    container,
    limitBytes: 4096,
  });
  if (Buffer.byteLength(result) > 4096)
    throw new Error("Forum native failure log exceeds its bound");
  return result;
}

async function requireOriginalNeverStarted(
  core: CoreV1Api,
  initial: V1Pod,
  current: ForumNativeRelease,
) {
  const assembled = reviewedContainer(initial, "assemble", current.image);
  const release = reviewedContainer(initial, "release", current.image);
  if (
    assembled.state?.terminated?.exitCode !== 1 ||
    !forumRuntimeImageMatches(assembled, current.image) ||
    release.state?.waiting?.reason !== "PodInitializing" ||
    release.started === true ||
    (release.containerID ?? "") !== "" ||
    release.state.running !== undefined ||
    release.state.terminated !== undefined
  )
    throw new Error(
      "Original Forum release may have entered its migration process",
    );
  const initialLog = await logs(core, initial, "assemble");
  const lines = initialLog.split("\n").map((line) => line.trim());
  const archivePath = `path: "releases/${current.bundle.digest.slice(7)}.zip",`;
  const archiveError = lines.some(
    (line, index) =>
      line === archivePath &&
      lines[index - 1]?.startsWith("S3Error:") === true &&
      /^code: "(?:ConnectionRefused|DNSResolveFailed)",?$/u.test(
        lines[index + 1] ?? "",
      ),
  );
  if (!archiveError)
    throw new Error(
      "Original Forum assembly does not prove a pre-unpack archive connection or DNS failure",
    );
}

async function requireRepairMissingJournal(
  core: CoreV1Api,
  repaired: V1Pod,
  current: ForumNativeRelease,
) {
  const init = reviewedContainer(repaired, "assemble", current.image);
  const repairRelease = reviewedContainer(repaired, "release", current.image);
  const releaseLog = await logs(core, repaired, "release");
  if (
    init.state?.terminated?.exitCode !== 0 ||
    !forumRuntimeImageMatches(init, current.image) ||
    repairRelease.state?.terminated?.exitCode !== 1 ||
    !forumRuntimeImageMatches(repairRelease, current.image) ||
    !releaseLog.split("\n").includes(`error: ${MissingJournal}`)
  )
    throw new Error(
      "Forum repair does not prove the missing-journal guard before mutation",
    );
}

export async function inspectForumPreMigrationState(
  context: ContentRecoveryContext,
  current: ForumNativeRelease,
  config: KubeConfig,
  command: RolloutCommandRunner,
): Promise<{ repaired: V1Pod | undefined; reapedCandidateJob: boolean }> {
  const read = contentNativeReader(config);
  const core = config.makeApiClient(CoreV1Api);
  const { receipts, original, repair } = parseForumReceipts(context);
  const candidateJobName =
    current.job ??
    `storm-forum-release-${forumReleaseId(context.deployment.deployment.id)}`;
  if (original === undefined) {
    await verifyAbsentOrReapedForumJob({
      context,
      namespace: current.namespace,
      candidateJobName,
      read,
      core,
      argoCandidateJob: current.argoCandidateJob,
    });
    return {
      repaired: undefined,
      reapedCandidateJob: current.argoCandidateJob === "failed",
    };
  }
  const checked = await loadOriginalOrVerifyReaped({
    context,
    namespace: current.namespace,
    candidateJobName,
    original: original.receipt,
    hasRepair: repair !== undefined,
    config,
    command,
    read,
    core,
    argoCandidateJob: current.argoCandidateJob,
  });
  if (checked === undefined) {
    return { repaired: undefined, reapedCandidateJob: true };
  }
  if (canonicalJson(checked.receipt) !== canonicalJson(original.receipt))
    throw new Error(
      "Forum original writer differs from its immutable native receipt",
    );
  const terminal = await proveContentNativeJobs(context, read);
  if (
    terminal.length !== receipts.length ||
    terminal.some(({ status, podsAbsent }) => status !== "Failed" || podsAbsent)
  )
    throw new Error(
      "Forum release and repair must both retain exact failed native Pods",
    );
  const initial = await requireFailedPod(read, original.receipt);
  await requireOriginalNeverStarted(core, initial, current);
  await requireNoActiveForumWriters(core, current.namespace);
  if (repair === undefined) {
    return { repaired: undefined, reapedCandidateJob: false };
  }
  await requireForumRepairSpec({
    read,
    checked,
    intentId: context.intent.id,
    receipt: repair.receipt,
  });
  const repaired = await requireFailedPod(read, repair.receipt);
  await requireRepairMissingJournal(core, repaired, current);
  return { repaired, reapedCandidateJob: false };
}

export async function requireForumPreMigration(
  context: ContentRecoveryContext,
  current: ForumNativeRelease,
  config: KubeConfig,
  command: RolloutCommandRunner,
): Promise<V1Pod | undefined> {
  const state = await inspectForumPreMigrationState(
    context,
    current,
    config,
    command,
  );
  return state.repaired;
}
