import { ApiObject, type Chart } from "cdk8s";
import { CI_CLUSTER_QUEUE } from "@shepherdjerred/homelab/cdk8s/src/resources/kueue-config.ts";
import {
  IMAGE_REFRESH_NAMESPACE,
  IMAGE_REFRESH_QUEUE,
  imageRefreshJobManifest,
} from "@shepherdjerred/ops-model/image-refresh-job.ts";

const POLICY = "delivery-image-refresh.sjer.red";
const INTENT = "delivery.shepherdjerred.com/request";
const FINGERPRINT = "delivery.shepherdjerred.com/fingerprint";
const QUEUE = "kueue.x-k8s.io/queue-name";
const KUEUE_WORKLOAD_ANNOTATION = "kueue.x-k8s.io/workload";
const KUEUE_CLUSTER_QUEUE_LABEL = "kueue.x-k8s.io/cluster-queue-name";
const KUEUE_LOCAL_QUEUE_LABEL = "kueue.x-k8s.io/local-queue-name";
const KUEUE_PODSET_LABEL = "kueue.x-k8s.io/podset";
const CONTROLLER =
  "system:serviceaccount:temporal:delivery-worker-job-controller";
const KUEUE = "system:serviceaccount:kueue-system:kueue-controller-manager";
const SENTINEL = "11111111-1111-4111-8111-111111111111";

function defaultContainer<T extends object>(container: T) {
  return {
    ...container,
    imagePullPolicy: "IfNotPresent",
    terminationMessagePath: "/dev/termination-log",
    terminationMessagePolicy: "File",
  };
}

/**
 * Job admission sees the API-server-defaulted PodSpec, not the submitted one.
 * Compare the complete shape so extra init containers, env, volumes, devices,
 * capabilities, host access, or commands fail closed. A Kubernetes upgrade
 * that changes defaults must be checked before this policy is enabled.
 */
export function defaultedImageRefreshPodSpec(runnerImage: string) {
  const spec = structuredClone(
    imageRefreshJobManifest({ intentId: SENTINEL, runnerImage }).spec.template
      .spec,
  );
  return {
    ...spec,
    containers: spec.containers.map((container) => defaultContainer(container)),
    initContainers: spec.initContainers.map((container) => ({
      ...defaultContainer(container),
      env: container.env.map((env) =>
        env.name === "POD_UID"
          ? {
              ...env,
              valueFrom: {
                fieldRef: { apiVersion: "v1", fieldPath: "metadata.uid" },
              },
            }
          : env,
      ),
    })),
    volumes: spec.volumes.map((volume) => ({
      ...volume,
      ...(volume.projected === undefined
        ? {}
        : { projected: { ...volume.projected, defaultMode: 420 } }),
      ...(volume.configMap === undefined
        ? {}
        : { configMap: { ...volume.configMap, defaultMode: 420 } }),
    })),
    dnsPolicy: "ClusterFirst",
    schedulerName: "default-scheduler",
    serviceAccount: "delivery-image-refresh",
    terminationGracePeriodSeconds: 30,
  };
}

export function imageRefreshPodSpecExpression(runnerImage: string): string {
  return `dyn(object.spec.template.spec) == ${celLiteral(defaultedImageRefreshPodSpec(runnerImage), `object.metadata.annotations[${JSON.stringify(INTENT)}]`)}`;
}

/** CEL map literals are homogeneous unless individual values are dyn-cast. */
function celLiteral(value: unknown, intentExpression: string): string {
  if (value === SENTINEL) return intentExpression;
  if (Array.isArray(value))
    return `[${value.map((item) => `dyn(${celLiteral(item, intentExpression)})`).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .map(
        ([key, item]) =>
          `${JSON.stringify(key)}:dyn(${celLiteral(item, intentExpression)})`,
      )
      .join(",")}}`;
  if (
    value === undefined ||
    typeof value === "function" ||
    typeof value === "symbol"
  )
    throw new Error("Unsupported CEL literal");
  return JSON.stringify(value);
}

/** Pod admission applies a few defaults beyond the Job template defaults. */
function imageRefreshPodExpression(runnerImage: string): string {
  const spec = defaultedImageRefreshPodSpec(runnerImage);
  const pod = {
    ...spec,
    enableServiceLinks: true,
    priority: 1000,
    preemptionPolicy: "Never",
    tolerations: [
      ...spec.tolerations,
      {
        effect: "NoExecute",
        key: "node.kubernetes.io/not-ready",
        operator: "Exists",
        tolerationSeconds: 300,
      },
      {
        effect: "NoExecute",
        key: "node.kubernetes.io/unreachable",
        operator: "Exists",
        tolerationSeconds: 300,
      },
    ],
  };
  return `dyn(object.spec) == ${celLiteral(pod, "object.spec.initContainers[0].env[0].value")}`;
}

/** Allow only the five Job-controller pod labels, plus Kueue's exact admission metadata once queued. */
export function imageRefreshPodTemplateMetadataExpression(): string {
  const queued = `has(object.metadata.labels) && '${QUEUE}' in object.metadata.labels && object.metadata.labels['${QUEUE}'] == '${IMAGE_REFRESH_QUEUE}'`;
  const annotations = "object.spec.template.metadata.annotations";
  const labels = "object.spec.template.metadata.labels";
  const noAnnotations = `(!has(${annotations}) || size(${annotations}) == 0)`;
  const kueueAnnotation = `(${queued} && has(${annotations}) && size(${annotations}) == 1 && '${KUEUE_WORKLOAD_ANNOTATION}' in ${annotations} && ${annotations}['${KUEUE_WORKLOAD_ANNOTATION}'].startsWith('job-' + object.metadata.name + '-') && ${annotations}['${KUEUE_WORKLOAD_ANNOTATION}'].matches('^job-delivery-refresh-[0-9a-f]{40}-[0-9a-f]{5}$'))`;
  const baseLabels =
    `has(${labels}) && 'app' in ${labels} && ${labels}['app'] == 'delivery-image-refresh'` +
    ` && 'batch.kubernetes.io/job-name' in ${labels} && ${labels}['batch.kubernetes.io/job-name'] == object.metadata.name` +
    ` && 'job-name' in ${labels} && ${labels}['job-name'] == object.metadata.name` +
    ` && 'batch.kubernetes.io/controller-uid' in ${labels} && ${labels}['batch.kubernetes.io/controller-uid'] == object.spec.selector.matchLabels['batch.kubernetes.io/controller-uid']` +
    ` && 'controller-uid' in ${labels} && ${labels}['controller-uid'] == object.spec.selector.matchLabels['batch.kubernetes.io/controller-uid']`;
  const kueueLabels =
    `(${queued} && size(${labels}) == 8` +
    ` && '${KUEUE_CLUSTER_QUEUE_LABEL}' in ${labels} && ${labels}['${KUEUE_CLUSTER_QUEUE_LABEL}'] == '${CI_CLUSTER_QUEUE}'` +
    ` && '${KUEUE_LOCAL_QUEUE_LABEL}' in ${labels} && ${labels}['${KUEUE_LOCAL_QUEUE_LABEL}'] == '${IMAGE_REFRESH_QUEUE}'` +
    ` && '${KUEUE_PODSET_LABEL}' in ${labels} && ${labels}['${KUEUE_PODSET_LABEL}'] == 'main')`;
  return `(${noAnnotations} || ${kueueAnnotation}) && ${baseLabels} && (size(${labels}) == 5 || ${kueueLabels})`;
}

/** Freeze the PodSpec across all updates; allow Kueue admission metadata/unsuspend while keeping controller updates metadata-only on the Job. */
function imageRefreshJobLifecycleExpression(): string {
  const createRule = `request.userInfo.username == '${CONTROLLER}' && object.spec.suspend && (!has(object.metadata.labels) || !('${QUEUE}' in object.metadata.labels))`;
  const updateRule =
    `object.spec.template.spec == oldObject.spec.template.spec` +
    ` && object.metadata.annotations['${INTENT}'] == oldObject.metadata.annotations['${INTENT}']` +
    ` && object.metadata.annotations['${FINGERPRINT}'] == oldObject.metadata.annotations['${FINGERPRINT}']` +
    ` && has(object.metadata.labels) && '${QUEUE}' in object.metadata.labels && object.metadata.labels['${QUEUE}'] == '${IMAGE_REFRESH_QUEUE}'` +
    ` && ((request.userInfo.username == '${CONTROLLER}' && object.spec.template == oldObject.spec.template && oldObject.spec.suspend && object.spec.suspend) || request.userInfo.username == '${KUEUE}')`;
  return `request.operation == 'CREATE' ? (${createRule}) : (${updateRule})`;
}

function imageRefreshJobMatchConditions() {
  const noFinalizersAdded =
    "(!has(object.metadata.finalizers) || object.metadata.finalizers.all(f, has(oldObject.metadata.finalizers) && f in oldObject.metadata.finalizers))";
  return [
    {
      name: "refresh-namespace",
      expression: `request.namespace == '${IMAGE_REFRESH_NAMESPACE}'`,
    },
    {
      name: "not-terminating-gc-cleanup",
      expression: `!(request.operation == 'UPDATE' && (!has(request.subResource) || request.subResource == '') && has(object.metadata.deletionTimestamp) && has(oldObject.metadata.deletionTimestamp) && object.spec == oldObject.spec && ${noFinalizersAdded})`,
    },
  ];
}

function createImageRefreshJobPolicy(chart: Chart, runnerImage: string) {
  new ApiObject(chart, "image-refresh-job-policy", {
    apiVersion: "admissionregistration.k8s.io/v1",
    kind: "ValidatingAdmissionPolicy",
    metadata: {
      name: POLICY,
      namespace: "",
      annotations: { "argocd.argoproj.io/sync-wave": "-30" },
    },
    spec: {
      failurePolicy: "Fail",
      matchConstraints: {
        resourceRules: [
          {
            apiGroups: ["batch"],
            apiVersions: ["v1"],
            operations: ["CREATE", "UPDATE"],
            resources: ["jobs"],
            scope: "Namespaced",
          },
        ],
      },
      matchConditions: imageRefreshJobMatchConditions(),
      validations: [
        {
          expression: `has(object.metadata.annotations) && '${INTENT}' in object.metadata.annotations && object.metadata.annotations['${INTENT}'].matches('^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$') && '${FINGERPRINT}' in object.metadata.annotations && object.metadata.annotations['${FINGERPRINT}'].matches('^[0-9a-f]{64}$') && object.metadata.name.matches('^delivery-refresh-[0-9a-f]{40}$')`,
          message: "Image refresh Job must identify its frozen request",
        },
        {
          expression: imageRefreshPodSpecExpression(runnerImage),
          message:
            "Image refresh Job pod must exactly match the approved runner recipe",
        },
        {
          expression: imageRefreshPodTemplateMetadataExpression(),
          message:
            "Image refresh pod template must not carry injected annotations or labels",
        },
        {
          expression:
            "object.spec.parallelism == 1 && object.spec.completions == 1 && object.spec.backoffLimit == 0 && object.spec.activeDeadlineSeconds == 21600 && !object.spec.manualSelector && (!has(object.spec.podFailurePolicy)) && (!has(object.spec.successPolicy)) && (!has(object.spec.ttlSecondsAfterFinished)) && (!has(object.spec.managedBy) || object.spec.managedBy == 'kubernetes.io/job-controller')",
          message: "Image refresh Job policy must use one bounded execution",
        },
        {
          expression: imageRefreshJobLifecycleExpression(),
          message:
            "Image refresh starts unqueued and cannot change its frozen template or request",
        },
      ],
    },
  });
  new ApiObject(chart, "image-refresh-job-policy-binding", {
    apiVersion: "admissionregistration.k8s.io/v1",
    kind: "ValidatingAdmissionPolicyBinding",
    metadata: {
      name: POLICY,
      namespace: "",
      annotations: { "argocd.argoproj.io/sync-wave": "-29" },
    },
    spec: { policyName: POLICY, validationActions: ["Deny"] },
  });
}

function createImageRefreshPodPolicy(chart: Chart, runnerImage: string) {
  const podPolicy = `${POLICY}-pod`;
  new ApiObject(chart, "image-refresh-pod-policy", {
    apiVersion: "admissionregistration.k8s.io/v1",
    kind: "ValidatingAdmissionPolicy",
    metadata: {
      name: podPolicy,
      namespace: "",
      annotations: { "argocd.argoproj.io/sync-wave": "-30" },
    },
    spec: {
      failurePolicy: "Fail",
      matchConstraints: {
        resourceRules: [
          {
            apiGroups: [""],
            apiVersions: ["v1"],
            operations: ["CREATE", "UPDATE"],
            resources: ["pods"],
            scope: "Namespaced",
          },
        ],
      },
      matchConditions: [
        {
          name: "refresh-namespace",
          expression: `request.namespace == '${IMAGE_REFRESH_NAMESPACE}'`,
        },
      ],
      validations: [
        {
          expression:
            "size(object.spec.initContainers) == 1 && size(object.spec.initContainers[0].env) == 3 && object.spec.initContainers[0].env[0].value.matches('^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')",
          message: "Image refresh pod must identify an intent",
        },
        {
          expression: `request.operation == 'CREATE' ? (${imageRefreshPodExpression(runnerImage)}) : object.spec == oldObject.spec`,
          message:
            "Image refresh pod must exactly match the approved runner and cannot be modified",
        },
      ],
    },
  });
  new ApiObject(chart, "image-refresh-pod-policy-binding", {
    apiVersion: "admissionregistration.k8s.io/v1",
    kind: "ValidatingAdmissionPolicyBinding",
    metadata: {
      name: podPolicy,
      namespace: "",
      annotations: { "argocd.argoproj.io/sync-wave": "-29" },
    },
    spec: { policyName: podPolicy, validationActions: ["Deny"] },
  });
}

export function createImageRefreshPolicies(chart: Chart, runnerImage: string) {
  createImageRefreshJobPolicy(chart, runnerImage);
  createImageRefreshPodPolicy(chart, runnerImage);
}
