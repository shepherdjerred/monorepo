import {
  V1Capabilities,
  V1ConfigMap,
  V1ConfigMapVolumeSource,
  V1Container,
  V1EmptyDirVolumeSource,
  V1Job,
  V1JobSpec,
  V1KeyToPath,
  V1LocalObjectReference,
  V1ObjectMeta,
  V1OwnerReference,
  V1PodSecurityContext,
  V1PodSpec,
  V1PodTemplateSpec,
  V1ResourceRequirements,
  V1SeccompProfile,
  V1SecurityContext,
  V1Volume,
  type V1ContainerStatus,
  type V1LabelSelector,
  type V1Pod,
  type V1Toleration,
} from "@kubernetes/client-node";
import { normalizePod } from "#lib/delivery/job-manifest.ts";
import { model } from "#lib/k8s-model.ts";
import { canonicalJson } from "homelab/scripts/canonical-json.ts";
import {
  RENOVATE_VERIFICATION_CONTAINERS as containers,
  RENOVATE_VERIFICATION_JOB_DEADLINE_SECONDS,
  RENOVATE_VERIFICATION_JOB_PREFIX,
  RENOVATE_VERIFICATION_JOB_TTL_SECONDS,
  RENOVATE_VERIFICATION_MOUNTS,
  RENOVATE_VERIFICATION_NAMESPACE,
  RENOVATE_VERIFICATION_PULL_SECRET,
  RENOVATE_VERIFICATION_REQUEST_FILE,
  RENOVATE_VERIFICATION_RESOURCES,
  RENOVATE_VERIFICATION_RUNNER,
  RENOVATE_VERIFICATION_SEAL_COMMAND,
  RENOVATE_VERIFICATION_SERVICE_ACCOUNT,
  RENOVATE_VERIFICATION_VOLUMES,
  RENOVATE_VERIFICATION_VOLUME_SIZES,
  RENOVATE_VERIFICATION_WORKING_DIR,
  RENOVATE_VERIFICATION_WORKLOAD_LABEL,
} from "homelab/src/renovate-verification-policy.ts";
import {
  RenovateVerificationJobIdentitySchema,
  type RenovateVerificationJobIdentity,
  type RenovateVerificationRequest,
  RenovateVerificationRequestSchema,
  verificationHash,
} from "./contract.ts";

const FINGERPRINT_ANNOTATION =
  "renovate.shepherdjerred.com/verification-fingerprint";
const WORKLOAD_LABELS = { [RENOVATE_VERIFICATION_WORKLOAD_LABEL]: "true" };
const EXECUTOR_UID = 1000;

function verificationContainer(
  stage: keyof typeof containers,
  image: string,
): V1Container {
  const seal = stage === "seal";
  const uid = seal ? 0 : EXECUTOR_UID;
  const resources = RENOVATE_VERIFICATION_RESOURCES[stage];
  return model(V1Container, {
    name: containers[stage],
    image,
    imagePullPolicy: "IfNotPresent",
    command: seal
      ? [...RENOVATE_VERIFICATION_SEAL_COMMAND]
      : [
          "bun",
          RENOVATE_VERIFICATION_RUNNER,
          stage === "fetch" ? "acquire" : "verify",
        ],
    ...(!seal && { workingDir: RENOVATE_VERIFICATION_WORKING_DIR }),
    ...(!seal && { volumeMounts: [...RENOVATE_VERIFICATION_MOUNTS[stage]] }),
    resources: model(V1ResourceRequirements, {
      requests: { ...resources.requests },
      limits: { ...resources.limits },
    }),
    securityContext: model(V1SecurityContext, {
      runAsUser: uid,
      runAsGroup: uid,
      runAsNonRoot: !seal,
      readOnlyRootFilesystem: true,
      allowPrivilegeEscalation: false,
      capabilities: model(V1Capabilities, {
        drop: ["ALL"],
        ...(seal && { add: ["NET_ADMIN"] }),
      }),
    }),
  });
}

export function renovateVerificationJobManifest(
  request: RenovateVerificationRequest,
  operationId: string,
): V1Job {
  if (operationId.length === 0)
    throw new Error("Verification Job requires a stable operation ID");
  const name = `${RENOVATE_VERIFICATION_JOB_PREFIX}${verificationHash(operationId).slice(0, 32)}`;
  const { runnerImage } = request;
  const spec = model(V1JobSpec, {
    completions: 1,
    parallelism: 1,
    backoffLimit: 0,
    activeDeadlineSeconds: RENOVATE_VERIFICATION_JOB_DEADLINE_SECONDS,
    ttlSecondsAfterFinished: RENOVATE_VERIFICATION_JOB_TTL_SECONDS,
    template: model(V1PodTemplateSpec, {
      metadata: model(V1ObjectMeta, { labels: { ...WORKLOAD_LABELS } }),
      spec: model(V1PodSpec, {
        serviceAccountName: RENOVATE_VERIFICATION_SERVICE_ACCOUNT,
        imagePullSecrets: [
          model(V1LocalObjectReference, {
            name: RENOVATE_VERIFICATION_PULL_SECRET,
          }),
        ],
        automountServiceAccountToken: false,
        enableServiceLinks: false,
        restartPolicy: "Never",
        securityContext: model(V1PodSecurityContext, {
          fsGroup: EXECUTOR_UID,
          seccompProfile: model(V1SeccompProfile, { type: "RuntimeDefault" }),
        }),
        initContainers: [
          verificationContainer("fetch", runnerImage),
          verificationContainer("seal", runnerImage),
        ],
        containers: [verificationContainer("verify", runnerImage)],
        volumes: [
          model(V1Volume, {
            name: RENOVATE_VERIFICATION_VOLUMES.request,
            configMap: model(V1ConfigMapVolumeSource, {
              name,
              items: [
                model(V1KeyToPath, {
                  key: RENOVATE_VERIFICATION_REQUEST_FILE,
                  path: RENOVATE_VERIFICATION_REQUEST_FILE,
                }),
              ],
            }),
          }),
          ...Object.entries(RENOVATE_VERIFICATION_VOLUME_SIZES).map(
            ([volume, sizeLimit]) =>
              model(V1Volume, {
                name: volume,
                emptyDir: model(V1EmptyDirVolumeSource, { sizeLimit }),
              }),
          ),
        ],
      }),
    }),
  });
  return model(V1Job, {
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: model(V1ObjectMeta, {
      namespace: RENOVATE_VERIFICATION_NAMESPACE,
      name,
      labels: { ...WORKLOAD_LABELS },
      annotations: {
        [FINGERPRINT_ANNOTATION]: verificationHash(
          canonicalJson({ request: JSON.stringify(request), spec }),
        ),
      },
    }),
    spec,
  });
}

/**
 * A retry can run on a newer image than the Job its interrupted attempt left
 * running. Bind the request to the Job's own image when that is a pinned
 * Temporal image; `jobMatches` still requires everything else to be exact.
 */
export function requestForExistingJob(
  request: RenovateVerificationRequest,
  job: V1Job,
): RenovateVerificationRequest {
  const adopted = RenovateVerificationRequestSchema.safeParse({
    ...request,
    runnerImage: job.spec?.template.spec?.containers[0]?.image,
  });
  return adopted.success ? adopted.data : request;
}

export function verificationJobIdentity(
  job: V1Job,
): RenovateVerificationJobIdentity {
  return RenovateVerificationJobIdentitySchema.parse({
    namespace: job.metadata?.namespace,
    name: job.metadata?.name,
    uid: job.metadata?.uid,
    specFingerprint: job.metadata?.annotations?.[FINGERPRINT_ANNOTATION],
  });
}

export function renovateVerificationConfigMap(
  identity: RenovateVerificationJobIdentity,
  request: RenovateVerificationRequest,
): V1ConfigMap {
  return model(V1ConfigMap, {
    apiVersion: "v1",
    kind: "ConfigMap",
    metadata: model(V1ObjectMeta, {
      namespace: identity.namespace,
      name: identity.name,
      labels: { ...WORKLOAD_LABELS },
      ownerReferences: [
        model(V1OwnerReference, {
          apiVersion: "batch/v1",
          kind: "Job",
          name: identity.name,
          uid: identity.uid,
          controller: true,
        }),
      ],
    }),
    immutable: true,
    data: { [RENOVATE_VERIFICATION_REQUEST_FILE]: JSON.stringify(request) },
  });
}

function workloadMetadataMatches(
  actual: V1ObjectMeta | undefined,
  expected: V1ObjectMeta | undefined,
): boolean {
  return (
    actual !== undefined &&
    expected !== undefined &&
    actual.name === expected.name &&
    actual.namespace === expected.namespace &&
    actual.deletionTimestamp === undefined &&
    actual.labels?.[RENOVATE_VERIFICATION_WORKLOAD_LABEL] === "true"
  );
}

export function configMapMatches(
  actual: V1ConfigMap,
  expected: V1ConfigMap,
): boolean {
  return (
    workloadMetadataMatches(actual.metadata, expected.metadata) &&
    canonicalJson(actual.metadata?.ownerReferences ?? []) ===
      canonicalJson(expected.metadata?.ownerReferences ?? []) &&
    actual.immutable === true &&
    Object.keys(actual.binaryData ?? {}).length === 0 &&
    canonicalJson(actual.data ?? {}) === canonicalJson(expected.data ?? {})
  );
}

function jobExecutionSpec(spec: V1JobSpec) {
  const {
    template,
    selector: _selector,
    completionMode = "NonIndexed",
    suspend = false,
    manualSelector = false,
    managedBy = "kubernetes.io/job-controller",
    podReplacementPolicy = "TerminatingOrFailed",
    ...executionSpec
  } = spec;
  return {
    ...executionSpec,
    completionMode,
    suspend,
    manualSelector,
    managedBy,
    podReplacementPolicy,
    pod: normalizePod(template.spec),
  };
}

function selectorMatches(
  selector: V1LabelSelector | undefined,
  uid = "",
): boolean {
  return (
    selector === undefined ||
    ((selector.matchExpressions?.length ?? 0) === 0 &&
      canonicalJson(selector.matchLabels ?? {}) ===
        canonicalJson({ "batch.kubernetes.io/controller-uid": uid }))
  );
}

function templateMetadataMatches(
  actual: V1ObjectMeta | undefined,
  expected: V1ObjectMeta | undefined,
): boolean {
  return (
    actual?.labels?.[RENOVATE_VERIFICATION_WORKLOAD_LABEL] === "true" &&
    canonicalJson(actual.annotations ?? {}) ===
      canonicalJson(expected?.annotations ?? {})
  );
}

export function jobMatches(actual: V1Job, expected: V1Job): boolean {
  const actualSpec = actual.spec;
  const expectedSpec = expected.spec;
  return (
    actualSpec?.template.spec !== undefined &&
    expectedSpec?.template.spec !== undefined &&
    workloadMetadataMatches(actual.metadata, expected.metadata) &&
    actual.metadata?.annotations?.[FINGERPRINT_ANNOTATION] ===
      expected.metadata?.annotations?.[FINGERPRINT_ANNOTATION] &&
    templateMetadataMatches(
      actualSpec.template.metadata,
      expectedSpec.template.metadata,
    ) &&
    selectorMatches(actualSpec.selector, actual.metadata?.uid) &&
    canonicalJson(jobExecutionSpec(actualSpec)) ===
      canonicalJson(jobExecutionSpec(expectedSpec))
  );
}

function defaultPodToleration(toleration: V1Toleration): boolean {
  if (toleration.operator !== "Exists" || toleration.value !== undefined)
    return false;
  if (toleration.key === "node.kubernetes.io/memory-pressure") {
    return (
      toleration.effect === "NoSchedule" &&
      toleration.tolerationSeconds === undefined
    );
  }
  return (
    (toleration.key === "node.kubernetes.io/not-ready" ||
      toleration.key === "node.kubernetes.io/unreachable") &&
    toleration.effect === "NoExecute" &&
    toleration.tolerationSeconds === 300
  );
}

export function verificationPodMatches(
  actual: V1Pod,
  expected: V1Job,
): boolean {
  if (actual.spec === undefined || expected.spec?.template.spec === undefined)
    return false;
  // These are populated after the Job controller creates and schedules the Pod.
  const { nodeName, tolerations, ...pod } = actual.spec;
  if (nodeName === undefined || nodeName === "") return false;
  if (pod.priority === 0) delete pod.priority;
  if (pod.preemptionPolicy === "PreemptLowerPriority")
    delete pod.preemptionPolicy;
  const customTolerations =
    tolerations?.filter((entry) => !defaultPodToleration(entry)) ?? [];
  return (
    actual.metadata?.deletionTimestamp === undefined &&
    actual.metadata?.labels?.[RENOVATE_VERIFICATION_WORKLOAD_LABEL] ===
      "true" &&
    customTolerations.length === 0 &&
    canonicalJson(normalizePod(pod)) ===
      canonicalJson(normalizePod(expected.spec.template.spec))
  );
}

export function containerDigest(
  status: V1ContainerStatus,
  image: string,
): string | undefined {
  if (status.restartCount !== 0 || status.state?.terminated?.exitCode !== 0) {
    return undefined;
  }

  // The observed Pod spec already establishes the exact requested image.
  // Containerd can report a bare image config digest in status.image and a
  // registry reference with a platform or index digest in status.imageID.
  const digestPattern = /^sha256:[a-f0-9]{64}$/u;
  if (
    !digestPattern.test(status.image) &&
    qualifyImageReference(status.image) !== image
  ) {
    return undefined;
  }

  const bareImageId = status.imageID.replace(/^containerd:\/\//u, "");
  if (digestPattern.test(bareImageId)) return bareImageId;

  const repository = image.slice(0, image.indexOf("@"));
  const imageId = qualifyImageReference(status.imageID);
  const prefix = `${repository}@`;
  if (!imageId.startsWith(prefix)) return undefined;
  const runtimeDigest = imageId.slice(prefix.length);
  return digestPattern.test(runtimeDigest) ? runtimeDigest : undefined;
}

function qualifyImageReference(image: string): string {
  const reference = image.replace(/^docker-pullable:\/\//u, "");
  return reference.startsWith("docker.io/")
    ? reference
    : `docker.io/${reference}`;
}
