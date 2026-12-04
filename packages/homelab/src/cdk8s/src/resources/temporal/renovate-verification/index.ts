import type { Chart } from "cdk8s";
import {
  KubeNamespace,
  KubeNetworkPolicy,
  KubeRole,
  KubeRoleBinding,
  KubeServiceAccount,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { OnePasswordItem } from "@shepherdjerred/homelab/cdk8s/generated/imports/onepassword.com.ts";
import {
  dnsEgressRule,
  publicAddressPeer,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { vaultItemPath } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import {
  RENOVATE_VERIFICATION_CONTROLLER_ACCOUNT,
  RENOVATE_VERIFICATION_NAMESPACE,
  RENOVATE_VERIFICATION_PULL_SECRET,
  RENOVATE_VERIFICATION_SERVICE_ACCOUNT,
} from "homelab/src/renovate-verification-policy.ts";
import { createRenovateVerificationAdmission } from "./admission.ts";

/** The Temporal dispatcher owns the Jobs. No credential enters their Pods. */
export function createRenovateVerification(chart: Chart): void {
  const namespace = RENOVATE_VERIFICATION_NAMESPACE;
  new KubeNamespace(chart, "renovate-verification-namespace", {
    metadata: {
      name: namespace,
      namespace: "",
      labels: {
        // Pod Security Admission cannot except only the NET_ADMIN seal init.
        // Namespace-scoped validating admission allows it solely in that init.
        "pod-security.kubernetes.io/enforce": "privileged",
        "pod-security.kubernetes.io/audit": "baseline",
        "pod-security.kubernetes.io/warn": "baseline",
      },
    },
  });
  // Only kubelet consumes the existing Docker Hub reader to pull the private
  // Temporal image. Admission excludes Secret volumes and environment refs.
  new OnePasswordItem(chart, RENOVATE_VERIFICATION_PULL_SECRET, {
    metadata: { name: RENOVATE_VERIFICATION_PULL_SECRET, namespace },
    type: "kubernetes.io/dockerconfigjson",
    spec: { itemPath: vaultItemPath("ngzmppq52zm7sii6ato2mv3sbi") },
  });
  new KubeServiceAccount(chart, "renovate-verification-executor", {
    metadata: { name: RENOVATE_VERIFICATION_SERVICE_ACCOUNT, namespace },
    automountServiceAccountToken: false,
  });

  const role = new KubeRole(chart, "renovate-verification-controller-role", {
    metadata: { name: "renovate-verification-controller", namespace },
    rules: [
      { apiGroups: [""], resources: ["configmaps"], verbs: ["create", "get"] },
      { apiGroups: ["batch"], resources: ["jobs"], verbs: ["create", "get"] },
      { apiGroups: [""], resources: ["pods"], verbs: ["get", "list"] },
    ],
  });
  new KubeRoleBinding(chart, "renovate-verification-controller-binding", {
    metadata: { name: "renovate-verification-controller", namespace },
    roleRef: {
      apiGroup: "rbac.authorization.k8s.io",
      kind: "Role",
      name: role.name,
    },
    subjects: [
      {
        kind: "ServiceAccount",
        name: RENOVATE_VERIFICATION_CONTROLLER_ACCOUNT,
        namespace: chart.namespace,
      },
    ],
  });

  new KubeNetworkPolicy(chart, "renovate-verification-network", {
    metadata: { name: "renovate-verification", namespace },
    spec: {
      podSelector: {},
      policyTypes: ["Ingress", "Egress"],
      ingress: [],
      // Shared Pod networking permits acquisition while the trusted fetch init
      // runs. The seal init closes every non-loopback route before verification.
      egress: [
        dnsEgressRule(),
        { to: [publicAddressPeer()], ports: [tcp(443)] },
      ],
    },
  });
  createRenovateVerificationAdmission(chart);
}
