import type { Chart } from "cdk8s";
import {
  KubeNamespace,
  KubeNetworkPolicy,
  KubeResourceQuota,
  KubeServiceAccount,
  Quantity,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import {
  MEDIA_RESTORE_CLAIMS,
  MEDIA_RESTORE_NAMESPACE,
} from "@shepherdjerred/homelab/cdk8s/src/backup-policy/pvc-backup-policy.ts";

/** Empty recovery destination. Only the operator supplies a single verification Pod. */
export function createMediaRestoreNamespace(chart: Chart): void {
  const namespace = MEDIA_RESTORE_NAMESPACE;
  new KubeNamespace(chart, "media-restore-namespace", {
    metadata: {
      name: namespace,
      namespace: "",
      labels: {
        "pod-security.kubernetes.io/enforce": "restricted",
        "pod-security.kubernetes.io/audit": "restricted",
        "pod-security.kubernetes.io/warn": "restricted",
      },
    },
  });
  new KubeServiceAccount(chart, "media-restore-default", {
    metadata: { name: "default", namespace },
    automountServiceAccountToken: false,
  });
  new KubeNetworkPolicy(chart, "media-restore-network", {
    metadata: { name: "deny-all", namespace },
    spec: {
      podSelector: {},
      policyTypes: ["Ingress", "Egress"],
      ingress: [],
      egress: [],
    },
  });
  const zero = Quantity.fromString("0");
  const one = Quantity.fromString("1");
  new KubeResourceQuota(chart, "media-restore-quota", {
    metadata: { name: "verification-only", namespace },
    spec: {
      hard: {
        persistentvolumeclaims: Quantity.fromString(
          String(MEDIA_RESTORE_CLAIMS.length),
        ),
        pods: one,
        secrets: zero,
        services: zero,
        replicationcontrollers: zero,
        "count/serviceaccounts": one,
        "count/networkpolicies.networking.k8s.io": one,
        "count/rolebindings.rbac.authorization.k8s.io": zero,
        "count/deployments.apps": zero,
        "count/replicasets.apps": zero,
        "count/statefulsets.apps": zero,
        "count/daemonsets.apps": zero,
        "count/jobs.batch": zero,
        "count/cronjobs.batch": zero,
      },
    },
  });
}
