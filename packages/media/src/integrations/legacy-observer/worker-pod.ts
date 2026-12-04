import { z } from "zod";
import {
  LegacyObservationError,
  observerDigest,
  type Resource,
} from "./wire.ts";

const template = z.object({
  template: z.object({ spec: z.record(z.string(), z.unknown()) }),
});
const podCondition = z.object({ type: z.string(), status: z.string() });
const stoppedConditions = z.array(
  podCondition.extend({ reason: z.string().optional() }),
);
const recreate = z.object({ type: z.literal("Recreate") });
const scaledDownReplicaSet = z.object({
  observedGeneration: z.int().positive(),
  replicas: z.literal(0),
  readyReplicas: z.literal(0).optional(),
  availableReplicas: z.literal(0).optional(),
});
const filesContainer = z.object({ name: z.literal("media-files") });
const filesOnly = z.object({
  containers: z.tuple([filesContainer]),
  initContainers: z.tuple([]).optional(),
  ephemeralContainers: z.tuple([]).optional(),
});
const terminatedFiles = z.object({
  phase: z.literal("Failed"),
  reason: z.literal("Terminated"),
  conditions: stoppedConditions,
  containerStatuses: z.tuple([
    filesContainer.extend({
      ready: z.literal(false),
      state: z.strictObject({
        terminated: z.object({
          containerID: z.string().min(1),
          exitCode: z.int(),
          finishedAt: z.iso.datetime(),
        }),
      }),
    }),
  ]),
  initContainerStatuses: z.tuple([]).optional(),
  ephemeralContainerStatuses: z.tuple([]).optional(),
});

function kubeletStoppedFilesPod(pod: Resource) {
  if (!filesOnly.safeParse(pod.spec).success) return false;
  const status = terminatedFiles.safeParse(pod.status);
  if (!status.success) return false;
  const byType = new Map(
    status.data.conditions.map((value) => [value.type, value]),
  );
  const disruption = byType.get("DisruptionTarget");
  const sandbox = byType.get("PodReadyToStartContainers");
  return (
    byType.size === status.data.conditions.length &&
    byType.get("Ready")?.status === "False" &&
    disruption?.status === "True" &&
    disruption.reason === "TerminationByKubelet" &&
    sandbox?.status === "False" &&
    sandbox.reason === "PodSandboxNotReady"
  );
}

/** Require kubelet shutdown and a scaled-down prior ReplicaSet before excluding a Pod. */
function isStoppedPriorWorker(
  pod: Resource,
  sets: Resource[],
  currentTemplateDigest: string,
) {
  const owner = pod.metadata.ownerReferences[0];
  if (
    pod.metadata.deletionTimestamp !== undefined ||
    pod.metadata.ownerReferences.length !== 1 ||
    owner?.kind !== "ReplicaSet" ||
    !kubeletStoppedFilesPod(pod)
  )
    return false;
  const set = sets.find(
    (item) =>
      item.metadata.uid === owner.uid && item.metadata.name === owner.name,
  );
  if (
    set?.metadata.ownerReferences.length !== 1 ||
    set.metadata.deletionTimestamp !== undefined ||
    set.spec["replicas"] !== 0
  )
    return false;
  const replicaSetStatus = scaledDownReplicaSet.safeParse(set.status);
  const priorTemplate = template.safeParse(set.spec);
  return (
    replicaSetStatus.success &&
    replicaSetStatus.data.observedGeneration === set.metadata.generation &&
    priorTemplate.success &&
    observerDigest(priorTemplate.data.template.spec) !== currentTemplateDigest
  );
}

export function canonicalWorkerPod(
  deployment: Resource,
  inventory: Resource[],
) {
  const sets = inventory.filter(
    (item) =>
      item.kind === "ReplicaSet" &&
      item.metadata.ownerReferences.some(
        (owner) =>
          owner.kind === "Deployment" &&
          owner.uid === deployment.metadata.uid &&
          owner.name === deployment.metadata.name,
      ),
  );
  const setIds = new Set(sets.map((item) => item.metadata.uid));
  const currentDigest = observerDigest(
    template.parse(deployment.spec).template.spec,
  );
  const isRecreate = recreate.safeParse(deployment.spec["strategy"]).success;
  const pods = inventory.filter(
    (item) =>
      item.kind === "Pod" &&
      (item.metadata.name.startsWith(`${deployment.metadata.name}-`) ||
        item.metadata.ownerReferences.some((owner) => setIds.has(owner.uid))) &&
      (!isRecreate || !isStoppedPriorWorker(item, sets, currentDigest)),
  );
  const pod = pods[0];
  if (pod === undefined || pods.length !== 1)
    throw new LegacyObservationError("canonical_worker_not_unique");
  if (
    pod.metadata.deletionTimestamp !== undefined ||
    pod.status["phase"] !== "Running"
  )
    throw new LegacyObservationError("canonical_worker_not_running");
  const podConditions = z.array(podCondition).parse(pod.status["conditions"]);
  if (
    !podConditions.some(
      (condition) => condition.type === "Ready" && condition.status === "True",
    )
  )
    throw new LegacyObservationError("canonical_worker_not_ready");
  const owner = pod.metadata.ownerReferences[0];
  const set = sets.find((item) => item.metadata.uid === owner?.uid);
  if (
    set === undefined ||
    pod.metadata.ownerReferences.length !== 1 ||
    owner?.kind !== "ReplicaSet" ||
    owner.name !== set.metadata.name ||
    set.metadata.deletionTimestamp !== undefined
  )
    throw new LegacyObservationError("canonical_worker_lineage_changed");
  if (observerDigest(template.parse(set.spec).template.spec) !== currentDigest)
    throw new LegacyObservationError("canonical_worker_old_template");
  const status = z
    .object({
      observedGeneration: z.int().nonnegative(),
      replicas: z.literal(1),
      readyReplicas: z.literal(1),
      updatedReplicas: z.literal(1),
    })
    .safeParse(deployment.status);
  if (
    deployment.spec["replicas"] !== 1 ||
    !status.success ||
    status.data.observedGeneration !== deployment.metadata.generation
  )
    throw new LegacyObservationError("canonical_worker_rollout_incomplete");
  return { pod, replicaSetUid: set.metadata.uid };
}
