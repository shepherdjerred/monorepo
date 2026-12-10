import type { Chart } from "cdk8s";
import type { ServiceAccount } from "cdk8s-plus-31";
import {
  KubeRole,
  KubeRoleBinding,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { WOODPECKER_CI_NAMESPACE } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/ci/woodpecker-credentials.ts";
import { CI_WORKSPACE_GOLDEN_CONFIG_MAP } from "@shepherdjerred/homelab/cdk8s/src/resources/woodpecker/workspace-clone-policy.ts";
import {
  CI_RAM_GOLDEN_CONFIG_MAP,
  CI_WORKSPACE_ROUTE_CONFIG_MAP,
} from "@shepherdjerred/homelab/cdk8s/src/resources/woodpecker/workspace-route.ts";
import {
  WOODPECKER_WORKSPACE_GOLDEN_CLAIM,
  WOODPECKER_WORKSPACE_GOLDEN_RAM_CLAIM,
} from "@shepherdjerred/homelab/cdk8s/src/resources/woodpecker/caches.ts";

export const CI_WORKSPACE_GOLDEN_ROLE = "temporal-worker-ci-workspace-golden";

/**
 * Lets the infra worker's `publishCiWorkspaceGoldenSnapshot` read the golden
 * workspace claim's capacity, snapshot it, point the workspace clone policy's parameter at the
 * new snapshot, and delete superseded snapshots. A snapshot that still has
 * workspace clones stays until they are gone; ZFS refuses to destroy it.
 *
 * The RAM golden activities do the same for the RAM pool's golden claim and
 * its parameter. They also read the route ConfigMap for the live pool GUID,
 * create the RAM golden claim, deleting one left from an earlier pool, and
 * list claims so no RAM snapshot a claim still clones is pruned.
 *
 * Creating a ConfigMap or claim cannot be limited by name; reading, updating
 * and deleting them can.
 */
export function createTemporalWorkerCiWorkspaceGoldenRbac(
  chart: Chart,
  serviceAccounts: readonly ServiceAccount[],
): void {
  new KubeRole(chart, "temporal-worker-ci-workspace-golden", {
    metadata: {
      name: CI_WORKSPACE_GOLDEN_ROLE,
      namespace: WOODPECKER_CI_NAMESPACE,
    },
    rules: [
      {
        apiGroups: ["snapshot.storage.k8s.io"],
        resources: ["volumesnapshots"],
        verbs: ["create", "get", "list", "delete"],
      },
      { apiGroups: [""], resources: ["configmaps"], verbs: ["create"] },
      {
        apiGroups: [""],
        resources: ["configmaps"],
        resourceNames: [CI_WORKSPACE_GOLDEN_CONFIG_MAP],
        verbs: ["get", "update"],
      },
      {
        apiGroups: [""],
        resources: ["configmaps"],
        resourceNames: [CI_RAM_GOLDEN_CONFIG_MAP],
        verbs: ["get", "update"],
      },
      {
        apiGroups: [""],
        resources: ["configmaps"],
        resourceNames: [CI_WORKSPACE_ROUTE_CONFIG_MAP],
        verbs: ["get"],
      },
      {
        apiGroups: [""],
        resources: ["persistentvolumeclaims"],
        resourceNames: [WOODPECKER_WORKSPACE_GOLDEN_CLAIM],
        verbs: ["get"],
      },
      {
        // Create the RAM golden claim; list claims so a RAM snapshot a
        // Pending or Bound claim still clones is never pruned.
        apiGroups: [""],
        resources: ["persistentvolumeclaims"],
        verbs: ["create", "list"],
      },
      {
        apiGroups: [""],
        resources: ["persistentvolumeclaims"],
        resourceNames: [WOODPECKER_WORKSPACE_GOLDEN_RAM_CLAIM],
        verbs: ["get", "delete"],
      },
    ],
  });
  new KubeRoleBinding(chart, "temporal-worker-ci-workspace-golden-binding", {
    metadata: {
      name: CI_WORKSPACE_GOLDEN_ROLE,
      namespace: WOODPECKER_CI_NAMESPACE,
    },
    roleRef: {
      apiGroup: "rbac.authorization.k8s.io",
      kind: "Role",
      name: CI_WORKSPACE_GOLDEN_ROLE,
    },
    subjects: serviceAccounts.map((serviceAccount) => ({
      kind: "ServiceAccount",
      name: serviceAccount.name,
      namespace: serviceAccount.metadata.namespace ?? "temporal",
    })),
  });
}
