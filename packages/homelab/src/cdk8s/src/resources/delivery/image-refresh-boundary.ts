import { ApiObject, type Chart } from "cdk8s";
import {
  KubeNamespace,
  KubeNetworkPolicy,
  KubeRole,
  KubeRoleBinding,
  KubeServiceAccount,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { OnePasswordItem } from "@shepherdjerred/homelab/cdk8s/generated/imports/onepassword.com.ts";
import { LocalQueueV1Beta2 } from "@shepherdjerred/homelab/cdk8s/generated/imports/kueue.x-k8s.io.ts";
import {
  dnsEgressRule,
  externalHttpsEgressRule,
  nsPeer,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { vaultItemPath } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { CI_CLUSTER_QUEUE } from "@shepherdjerred/homelab/cdk8s/src/resources/kueue-config.ts";
import { createHomelabIssuedCertificate } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/platform/cert-manager.ts";
import {
  IMAGE_REFRESH_NAMESPACE,
  imageRefreshJobManifest,
} from "@shepherdjerred/ops-model/image-refresh-job.ts";

const POLICY = "delivery-image-refresh.sjer.red";
const INTENT = "delivery.shepherdjerred.com/request";
const FINGERPRINT = "delivery.shepherdjerred.com/fingerprint";
const QUEUE = "kueue.x-k8s.io/queue-name";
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
      ...(volume.secret === undefined
        ? {}
        : { secret: { ...volume.secret, defaultMode: 420 } }),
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
export function imageRefreshPodExpression(runnerImage: string): string {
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

export type ImageRefreshBoundaryInputs = {
  /** A qualified image containing the immutable verifier and builder. */
  runnerImage: string;
  registryItemId: string;
  pullItemId: string;
};

/**
 * Deliberately not invoked until real credentials and a qualified runner
 * digest exist. No placeholder item IDs or wildcard image references.
 */
export function createImageRefreshBoundary(
  chart: Chart,
  input: ImageRefreshBoundaryInputs,
) {
  if (
    !/^docker\.io\/shepherdjerred\/ci-base@sha256:[a-f0-9]{64}$/u.test(
      input.runnerImage,
    )
  )
    throw new Error("Image refresh requires an exact approved runner digest");
  for (const id of [input.registryItemId, input.pullItemId])
    if (!/^[a-z0-9]{26}$/u.test(id))
      throw new Error("Image refresh requires real 1Password item IDs");

  const metadata = { namespace: IMAGE_REFRESH_NAMESPACE };
  new KubeNamespace(chart, "image-refresh-namespace", {
    metadata: {
      name: IMAGE_REFRESH_NAMESPACE,
      namespace: "",
      labels: {
        "kueue.x-k8s.io/managed-namespace": "true",
        "pod-security.kubernetes.io/enforce": "restricted",
      },
    },
  });
  new LocalQueueV1Beta2(chart, "image-refresh-queue", {
    metadata: { ...metadata, name: "delivery" },
    spec: { clusterQueue: CI_CLUSTER_QUEUE },
  });
  new KubeServiceAccount(chart, "image-refresh-account", {
    metadata: { ...metadata, name: "delivery-image-refresh" },
    automountServiceAccountToken: false,
  });
  new KubeRole(chart, "image-refresh-controller-role", {
    metadata: { ...metadata, name: "delivery-image-refresh-controller" },
    rules: [
      {
        apiGroups: ["batch"],
        resources: ["jobs"],
        verbs: ["create", "delete", "get", "list", "patch"],
      },
      { apiGroups: [""], resources: ["pods"], verbs: ["get", "list"] },
      { apiGroups: [""], resources: ["pods/log"], verbs: ["get"] },
    ],
  });
  new KubeRoleBinding(chart, "image-refresh-controller-binding", {
    metadata: { ...metadata, name: "delivery-image-refresh-controller" },
    roleRef: {
      apiGroup: "rbac.authorization.k8s.io",
      kind: "Role",
      name: "delivery-image-refresh-controller",
    },
    subjects: [
      {
        kind: "ServiceAccount",
        namespace: "temporal",
        name: "delivery-worker-job-controller",
      },
    ],
  });
  new OnePasswordItem(chart, "image-refresh-registry", {
    metadata: { ...metadata, name: "delivery-image-refresh-registry" },
    spec: { itemPath: vaultItemPath(input.registryItemId) },
  });
  new OnePasswordItem(chart, "image-refresh-pull", {
    metadata: {
      ...metadata,
      name: "dockerhub-pull-delivery-image-refresh-jobs",
    },
    type: "kubernetes.io/dockerconfigjson",
    spec: { itemPath: vaultItemPath(input.pullItemId) },
  });
  createHomelabIssuedCertificate(chart, "image-refresh-client-ca", {
    name: "delivery-image-refresh-ca",
    namespace: IMAGE_REFRESH_NAMESPACE,
    secretName: "delivery-image-refresh-ca",
    commonName:
      "delivery-image-refresh-ca.delivery-image-refresh-jobs.svc.cluster.local",
    dnsNames: [
      "delivery-image-refresh-ca.delivery-image-refresh-jobs.svc.cluster.local",
    ],
    annotations: { "argocd.argoproj.io/sync-wave": "-1" },
  });
  new KubeNetworkPolicy(chart, "image-refresh-network", {
    metadata,
    spec: {
      podSelector: { matchLabels: { app: "delivery-image-refresh" } },
      policyTypes: ["Ingress", "Egress"],
      ingress: [],
      egress: [
        dnsEgressRule(),
        externalHttpsEgressRule(),
        {
          to: [
            {
              ...nsPeer("delivery"),
              podSelector: { matchLabels: { app: "delivery" } },
            },
          ],
          ports: [tcp(7354)],
        },
        {
          to: [
            {
              ...nsPeer("buildkitd"),
              podSelector: { matchLabels: { app: "buildkitd" } },
            },
          ],
          ports: [tcp(1234)],
        },
      ],
    },
  });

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
      matchConditions: [
        {
          name: "refresh-namespace",
          expression: `request.namespace == '${IMAGE_REFRESH_NAMESPACE}'`,
        },
      ],
      validations: [
        {
          expression: `has(object.metadata.annotations) && '${INTENT}' in object.metadata.annotations && object.metadata.annotations['${INTENT}'].matches('^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$') && '${FINGERPRINT}' in object.metadata.annotations && object.metadata.annotations['${FINGERPRINT}'].matches('^[0-9a-f]{64}$') && object.metadata.name.matches('^delivery-refresh-[0-9a-f]{40}$')`,
          message: "Image refresh Job must identify its frozen request",
        },
        {
          expression: imageRefreshPodSpecExpression(input.runnerImage),
          message:
            "Image refresh Job pod must exactly match the approved runner recipe",
        },
        {
          expression:
            "(!has(object.spec.template.metadata.annotations) || size(object.spec.template.metadata.annotations) == 0) && has(object.spec.template.metadata.labels) && size(object.spec.template.metadata.labels) == 5 && object.spec.template.metadata.labels['app'] == 'delivery-image-refresh' && object.spec.template.metadata.labels['batch.kubernetes.io/job-name'] == object.metadata.name && object.spec.template.metadata.labels['job-name'] == object.metadata.name && object.spec.template.metadata.labels['batch.kubernetes.io/controller-uid'] == object.spec.selector.matchLabels['batch.kubernetes.io/controller-uid'] && object.spec.template.metadata.labels['controller-uid'] == object.spec.selector.matchLabels['batch.kubernetes.io/controller-uid']",
          message:
            "Image refresh pod template must not carry injected annotations or labels",
        },
        {
          expression:
            "object.spec.parallelism == 1 && object.spec.completions == 1 && object.spec.backoffLimit == 0 && object.spec.activeDeadlineSeconds == 21600 && !object.spec.manualSelector && (!has(object.spec.podFailurePolicy)) && (!has(object.spec.successPolicy)) && (!has(object.spec.ttlSecondsAfterFinished)) && (!has(object.spec.managedBy) || object.spec.managedBy == 'kubernetes.io/job-controller')",
          message: "Image refresh Job policy must use one bounded execution",
        },
        {
          expression: `request.operation == 'CREATE' ? (request.userInfo.username == '${CONTROLLER}' && object.spec.suspend && (!has(object.metadata.labels) || !('${QUEUE}' in object.metadata.labels))) : (object.spec.template == oldObject.spec.template && object.metadata.annotations['${INTENT}'] == oldObject.metadata.annotations['${INTENT}'] && object.metadata.annotations['${FINGERPRINT}'] == oldObject.metadata.annotations['${FINGERPRINT}'] && has(object.metadata.labels) && '${QUEUE}' in object.metadata.labels && object.metadata.labels['${QUEUE}'] == 'delivery' && ((request.userInfo.username == '${CONTROLLER}' && oldObject.spec.suspend && object.spec.suspend) || request.userInfo.username == '${KUEUE}'))`,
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
          expression: `request.operation == 'CREATE' ? (${imageRefreshPodExpression(input.runnerImage)}) : object.spec == oldObject.spec`,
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

/** Add to BuildKit ingress only together with the protected namespace policy. */
export function imageRefreshBuildkitIngress() {
  return {
    from: [
      {
        ...nsPeer(IMAGE_REFRESH_NAMESPACE),
        podSelector: { matchLabels: { app: "delivery-image-refresh" } },
      },
    ],
    ports: [tcp(1234)],
  };
}
