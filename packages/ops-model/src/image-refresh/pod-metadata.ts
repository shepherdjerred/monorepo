import { z } from "zod";

const BASE_POD_LABELS = [
  "app",
  "batch.kubernetes.io/controller-uid",
  "controller-uid",
  "batch.kubernetes.io/job-name",
  "job-name",
] as const;

const KUEUE_POD_LABELS = [
  "kueue.x-k8s.io/cluster-queue-name",
  "kueue.x-k8s.io/local-queue-name",
  "kueue.x-k8s.io/podset",
] as const;

const KUEUE_WORKLOAD_ANNOTATION = "kueue.x-k8s.io/workload";

function record(value: unknown): Record<string, unknown> {
  return z.record(z.string(), z.unknown()).parse(value);
}

function assertPodAnnotations(
  raw: unknown,
  expectedName: string,
  queued: boolean,
) {
  if (raw === undefined) return;
  if (!queued) throw new Error("Image refresh Job has unexpected pod metadata");
  const annotations = record(raw);
  const keys = Object.keys(annotations);
  if (keys.some((key) => key !== KUEUE_WORKLOAD_ANNOTATION))
    throw new Error("Image refresh Job has unexpected pod metadata");
  if (keys.length === 0) return;
  const workload = annotations[KUEUE_WORKLOAD_ANNOTATION];
  const prefix = `job-${expectedName}-`;
  if (
    typeof workload !== "string" ||
    !workload.startsWith(prefix) ||
    workload.length <= prefix.length
  )
    throw new Error(
      "Image refresh Job pod identity differs from its frozen request",
    );
}

function assertPodLabels(input: {
  podLabels: Record<string, unknown>;
  expectedName: string;
  expectedUid: string;
  queueName: string;
  queued: boolean;
}) {
  const { podLabels, expectedName, expectedUid, queueName, queued } = input;
  const allowed = new Set<string>(
    queued ? [...BASE_POD_LABELS, ...KUEUE_POD_LABELS] : BASE_POD_LABELS,
  );
  if (Object.keys(podLabels).some((key) => !allowed.has(key)))
    throw new Error("Image refresh Job has unexpected pod metadata");
  const expectedLabels: readonly [string, unknown][] = [
    ["batch.kubernetes.io/controller-uid", expectedUid],
    ["controller-uid", expectedUid],
    ["batch.kubernetes.io/job-name", expectedName],
    ["job-name", expectedName],
    ["kueue.x-k8s.io/local-queue-name", queueName],
    ["kueue.x-k8s.io/podset", "main"],
  ];
  const clusterQueue = podLabels["kueue.x-k8s.io/cluster-queue-name"];
  const invalidClusterQueue =
    Object.hasOwn(podLabels, "kueue.x-k8s.io/cluster-queue-name") &&
    (typeof clusterQueue !== "string" || clusterQueue.trim().length === 0);
  const invalidExpectedLabel = expectedLabels.some(
    ([key, value]) => Object.hasOwn(podLabels, key) && podLabels[key] !== value,
  );
  if (
    invalidClusterQueue ||
    invalidExpectedLabel ||
    podLabels["app"] !== "delivery-image-refresh"
  )
    throw new Error(
      "Image refresh Job pod identity differs from its frozen request",
    );
}

/** Validate pod template metadata, admitting Kueue labels and annotations only once queued. */
export function assertPodMetadata(input: {
  raw: unknown;
  expectedName: string;
  expectedUid: string;
  queueName: string;
  queued: boolean;
}) {
  const metadata = record(input.raw);
  const allowedKeys = input.queued ? ["labels", "annotations"] : ["labels"];
  if (Object.keys(metadata).some((key) => !allowedKeys.includes(key)))
    throw new Error("Image refresh Job has unexpected pod metadata");
  assertPodAnnotations(
    metadata["annotations"],
    input.expectedName,
    input.queued,
  );
  assertPodLabels({
    podLabels: record(metadata["labels"]),
    expectedName: input.expectedName,
    expectedUid: input.expectedUid,
    queueName: input.queueName,
    queued: input.queued,
  });
}
