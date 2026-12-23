import type { Chart } from "cdk8s";
import {
  KubeNamespace,
  KubeNetworkPolicy,
  KubeRole,
  KubeRoleBinding,
  KubeServiceAccount,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { LocalQueueV1Beta2 } from "@shepherdjerred/homelab/cdk8s/generated/imports/kueue.x-k8s.io.ts";
import {
  dnsEgressRule,
  externalHttpsEgressRule,
  nsPeer,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { CI_CLUSTER_QUEUE } from "@shepherdjerred/homelab/cdk8s/src/resources/kueue-config.ts";
import { IMAGE_REFRESH_NAMESPACE } from "@shepherdjerred/ops-model/image-refresh-job.ts";
import { createImageRefreshPolicies } from "./image-refresh-policy.ts";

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
  onePasswordSecret(chart, "image-refresh-registry", input.registryItemId, {
    ...metadata,
    name: "delivery-image-refresh-registry",
  });
  onePasswordSecret(chart, "image-refresh-pull", input.pullItemId, {
    ...metadata,
    name: "dockerhub-pull-delivery-image-refresh-jobs",
    type: "kubernetes.io/dockerconfigjson",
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
          // buildkitd is a dedicated single-workload namespace whose cdk8s-plus
          // Deployment pods do not carry app=buildkitd; match the namespace
          // peer on port 1234 just like woodpecker-ci.
          to: [nsPeer("buildkitd")],
          ports: [tcp(1234)],
        },
      ],
    },
  });
  createImageRefreshPolicies(chart, input.runnerImage);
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
