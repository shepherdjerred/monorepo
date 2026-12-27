import type { Chart } from "cdk8s";
import { Namespace } from "cdk8s-plus-31";
import { createStorageClasses } from "@shepherdjerred/homelab/cdk8s/src/misc/storage/storage-classes.ts";
import { createPriorityClasses } from "@shepherdjerred/homelab/cdk8s/src/misc/priority-classes.ts";
import { createCpuPowerCap } from "@shepherdjerred/homelab/cdk8s/src/resources/cpu-power-cap.ts";
import { createCertManagerNetworkPolicies } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/platform/cert-manager.ts";
import { createClusterCertificateAuthority } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/platform/cluster-pki.ts";
import { createCiRamPool } from "@shepherdjerred/homelab/cdk8s/src/resources/ci-ram-pool.ts";
import { createTailscaleProxyClasses } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/networking/tailscale.ts";
import {
  createOpenEBSNamespace,
  createOpenEbsNetworkPolicy,
} from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/platform/openebs.ts";
import {
  createNfdNamespace,
  createNfdNetworkPolicy,
} from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/platform/nfd.ts";
import {
  createIntelDevicePluginNetworkPolicies,
  createIntelDevicePluginOperatorNamespace,
} from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/apps/intel-device-plugin-operator.ts";
import {
  createKueueNamespace,
  createKueueNetworkPolicy,
} from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/platform/kueue.ts";
import {
  createPostgresOperatorNamespace,
  createPostgresOperatorNetworkPolicy,
} from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/platform/postgres-operator.ts";
import {
  createOnePasswordConnectWorkload,
  createOnePasswordNetworkPolicies,
} from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/platform/1password.ts";
import { createVeleroNamespaces } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/storage/velero.ts";
import { createSeaweedfsNamespace } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/storage/seaweedfs.ts";
import { createPromtailNamespace } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/observability/promtail.ts";
import { createAlloyNamespace } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/observability/alloy.ts";
import { createAlloyGatewayNamespace } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/observability/alloy-gateway.ts";
import { createPyroscopeNamespace } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/observability/pyroscope.ts";
import {
  createMcRouterNamespace,
  createMcRouterNetworkPolicy,
} from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/networking/mc-router.ts";
import { createCoreDnsCorefile } from "@shepherdjerred/homelab/cdk8s/src/resources/cluster-baseline/coredns.ts";
import { createMediaTokenReviewGrant } from "@shepherdjerred/homelab/cdk8s/src/resources/media/application/operator-auth.ts";

/** Pod-Security-labelled namespaces the root declares directly. */
export function createBaselineNamespaces(chart: Chart): void {
  new Namespace(chart, `maintenance-namespace`, {
    metadata: {
      name: `maintenance`,
      labels: {
        "pod-security.kubernetes.io/audit": "restricted",
      },
    },
  });

  new Namespace(chart, "prometheus-namespace", {
    metadata: {
      name: "prometheus",
      labels: {
        "pod-security.kubernetes.io/enforce": "privileged",
      },
    },
  });

  // The Tailscale operator creates privileged kernel-mode proxy pods here.
  // Without an explicit label, the cluster's baseline default rejects new proxies.
  new Namespace(chart, "tailscale-namespace", {
    metadata: {
      name: "tailscale",
      labels: {
        "pod-security.kubernetes.io/enforce": "privileged",
      },
    },
  });
}

/**
 * Enforces package power limits: Intel's stock sustained limit (PL1 125 W) and
 * a burst limit (PL2 180 W) below its stock 253 W, because bursts at stock
 * took the package to 99-100 °C on 26 of 31 days in December 2026. ASUS
 * firmware defaults PL1 to unlimited, which drove sustained 100 °C TJMax and
 * overheated the adjacent M.2 slots before the AIO cooler was installed
 * (2026-05-26). The original emergency cap was 95/140; raised to stock once
 * the AIO + per-drive NVMe cooling were verified.
 * See the original investigation.
 */
export function createCpuPowerCapGuard(chart: Chart): void {
  createCpuPowerCap(chart, { pl1Watts: 125, pl2Watts: 180 });
}

/**
 * Cluster-scoped platform baseline: storage and priority classes, the cluster
 * CA, Tailscale proxy classes, every namespace the root declares ahead of its
 * Application, the node power cap, the CoreDNS Corefile, and liskov's RAM
 * workspace pool. Kueue's queues deploy with Kueue
 * (`kueue-queues`). The namespace pull-secret mirrors are added by
 * `prepareDockerHubPullSecrets`.
 */
export function createClusterPlatform(chart: Chart): void {
  createStorageClasses(chart);
  createPriorityClasses(chart);
  createBaselineNamespaces(chart);
  createOpenEBSNamespace(chart);
  createOpenEbsNetworkPolicy(chart);
  createOnePasswordNetworkPolicies(chart);
  createOnePasswordConnectWorkload(chart);
  createTailscaleProxyClasses(chart);
  createIntelDevicePluginOperatorNamespace(chart);
  createIntelDevicePluginNetworkPolicies(chart);
  createClusterCertificateAuthority(chart);
  createCertManagerNetworkPolicies(chart);
  createNfdNamespace(chart);
  createNfdNetworkPolicy(chart);
  createMcRouterNamespace(chart);
  createMcRouterNetworkPolicy(chart);
  createPromtailNamespace(chart);
  createPyroscopeNamespace(chart);
  createAlloyNamespace(chart);
  createAlloyGatewayNamespace(chart);
  createKueueNamespace(chart);
  createKueueNetworkPolicy(chart);
  createCpuPowerCapGuard(chart);
  createCiRamPool(chart);
  createVeleroNamespaces(chart);
  createPostgresOperatorNamespace(chart);
  createPostgresOperatorNetworkPolicy(chart);
  createSeaweedfsNamespace(chart);
  createCoreDnsCorefile(chart);
  createMediaTokenReviewGrant(chart);
}
