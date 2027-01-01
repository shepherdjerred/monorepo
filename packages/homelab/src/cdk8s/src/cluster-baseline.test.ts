import { beforeAll, describe, expect, test } from "vitest";
import { App } from "cdk8s";
import { z } from "zod";
import launcherPublication from "@shepherdjerred/glitter-boys-launcher/published-release.json";
import { parsePublicationRecord } from "@shepherdjerred/glitter-boys-launcher/publication";
import { setupCharts } from "./setup-charts.ts";
import { transitionRendering } from "./release-configuration.ts";
import { APPLICATION_SOURCE_POLICY } from "./resources/argocd-application-admission.ts";
import {
  REQUIRE_IMAGE_DIGESTS_POLICY,
  createRequireImageDigestsPolicy,
} from "./resources/cluster-baseline/admission.ts";
import { renderAdmissionPolicies } from "./resources/woodpecker/admission-policy-test-support.ts";
import {
  HOMELAB_ROOT_CA_GENERATIONS,
  homelabRootCaName,
} from "./resources/argo-applications/platform/cluster-pki.ts";
import {
  BASELINE_CHART_APPLICATIONS,
  BASELINE_CHART_NAMESPACE,
  CLUSTER_ADMISSION_CHART,
  CLUSTER_OBSERVABILITY_CHART,
  CLUSTER_PLATFORM_CHART,
  ROOT_CHART,
} from "./misc/argo/baseline-charts.ts";

/**
 * The v2 cutover charts must render exactly the cluster objects the root chart
 * renders today, byte for byte, so that per-service Applications can take
 * over tracking without changing what the running system deploys. The
 * inventories below are explicit so that a resource added to, moved out of,
 * or renamed in either side fails here instead of drifting silently.
 */

const ManifestSchema = z
  .object({
    apiVersion: z.string(),
    kind: z.string(),
    metadata: z
      .object({ name: z.string(), namespace: z.string().optional() })
      .loose(),
  })
  .loose();
type Manifest = z.infer<typeof ManifestSchema>;

function objectKey(manifest: Manifest): string {
  return `${manifest.apiVersion}/${manifest.kind}/${manifest.metadata.namespace ?? "-"}/${manifest.metadata.name}`;
}

/** Under transition rendering only Delivery writes Application sources. */
const sourceWriterPolicy: [name: string, flavor: "Mutating" | "Validating"][] =
  transitionRendering() ? [[APPLICATION_SOURCE_POLICY, "Validating"]] : [];

const admissionPolicies: readonly [
  name: string,
  flavor: "Mutating" | "Validating",
][] = [
  ["argocd-application-sync-options.sjer.red", "Mutating"],
  ["argocd-application-lifecycle.sjer.red", "Validating"],
  ["pvc-backup-included.sjer.red", "Mutating"],
  ["pvc-backup-excluded.sjer.red", "Mutating"],
  ["pvc-backup-policy.sjer.red", "Validating"],
  ["woodpecker-workspace-seeds.sjer.red", "Mutating"],
  ["woodpecker-workspace-golden-ram-reader.sjer.red", "Mutating"],
  ["woodpecker-ci-pod-guard.sjer.red", "Validating"],
  ["woodpecker-ram-scratch.sjer.red", "Mutating"],
  ["woodpecker-ram-scratch-verify-extended.sjer.red", "Mutating"],
  ["woodpecker-ram-scratch-playwright-e2e.sjer.red", "Mutating"],
  ["woodpecker-ram-scratch-tofu-validate.sjer.red", "Mutating"],
  ["woodpecker-ram-scratch-guard.sjer.red", "Validating"],
  ["woodpecker-workspace-clone.sjer.red", "Mutating"],
  ["woodpecker-workspace-clone-guard.sjer.red", "Validating"],
  ["woodpecker-workspace-route.sjer.red", "Mutating"],
  ["woodpecker-workspace-route-guard.sjer.red", "Validating"],
  ["torvalds-request-overcommit.sjer.red", "Mutating"],
  [REQUIRE_IMAGE_DIGESTS_POLICY, "Validating"],
  ...sourceWriterPolicy,
];

const CLUSTER_ADMISSION_INVENTORY = admissionPolicies.flatMap(
  ([name, flavor]) => [
    `admissionregistration.k8s.io/v1/${flavor}AdmissionPolicy/argocd/${name}`,
    `admissionregistration.k8s.io/v1/${flavor}AdmissionPolicyBinding/argocd/${name}`,
  ],
);

const psaNamespaces = [
  "maintenance",
  "prometheus",
  "tailscale",
  "openebs",
  "intel-device-plugin-operator",
  "node-feature-discovery",
  "mc-router",
  "promtail",
  "pyroscope",
  "alloy",
  "alloy-gateway",
  "kueue-system",
  "node-tuning",
  "velero",
  "postgres-operator",
  "seaweedfs",
];

const CLUSTER_PLATFORM_INVENTORY = [
  "rbac.authorization.k8s.io/v1/ClusterRole//media-token-review",
  "rbac.authorization.k8s.io/v1/ClusterRoleBinding//media-token-review",
  "storage.k8s.io/v1/StorageClass/argocd/zfs-ssd",
  "storage.k8s.io/v1/StorageClass/argocd/zfs-ssd-lz4",
  "storage.k8s.io/v1/StorageClass/argocd/zfs-ssd-pg",
  "storage.k8s.io/v1/StorageClass/argocd/ci-workspace",
  "storage.k8s.io/v1/StorageClass/argocd/ci-workspace-ram",
  "storage.k8s.io/v1/StorageClass/argocd/ci-golden-ram",
  "storage.k8s.io/v1/StorageClass/argocd/mc-capture-fixture",
  "storage.k8s.io/v1/StorageClass/argocd/zfs-hdd",
  "snapshot.storage.k8s.io/v1/VolumeSnapshotClass/argocd/host-zfs-snapshot",
  "scheduling.k8s.io/v1/PriorityClass/argocd/service-burst",
  "scheduling.k8s.io/v1/PriorityClass/argocd/infrastructure-critical",
  "scheduling.k8s.io/v1/PriorityClass/argocd/service-standard",
  "scheduling.k8s.io/v1/PriorityClass/argocd/batch-low",
  "scheduling.k8s.io/v1/PriorityClass/argocd/ci-ram-pool-reclaim",
  "scheduling.k8s.io/v1/PriorityClass/argocd/ci-step",
  ...psaNamespaces.map((namespace) => `v1/Namespace/argocd/${namespace}`),
  "tailscale.com/v1alpha1/ProxyClass/argocd/standard",
  "tailscale.com/v1alpha1/ProxyClass/argocd/medium",
  "tailscale.com/v1alpha1/ProxyClass/argocd/heavy",
  "cert-manager.io/v1/Issuer/cert-manager/cert-manager-self-signed",
  ...HOMELAB_ROOT_CA_GENERATIONS.flatMap((generation) => [
    `cert-manager.io/v1/Certificate/cert-manager/${homelabRootCaName(generation)}`,
    `cert-manager.io/v1/ClusterIssuer/-/${homelabRootCaName(generation)}`,
  ]),
  "cert-manager.io/v1/Certificate/cert-manager/homelab-issuing-ca",
  "cert-manager.io/v1/ClusterIssuer/-/homelab-ca-issuer",
  "trust.cert-manager.io/v1alpha1/Bundle/-/homelab-ca-bundle",
  "cert-manager.io/v1/Certificate/argocd/argocd-server-tls",
  "v1/ServiceAccount/node-tuning/cpu-power-cap",
  "apps/v1/DaemonSet/node-tuning/cpu-power-cap",
  "networking.k8s.io/v1/NetworkPolicy/node-tuning/cpu-power-cap-netpol",
  "networking.k8s.io/v1/NetworkPolicy/openebs/openebs-netpol",
  "networking.k8s.io/v1/NetworkPolicy/1password/onepassword-connect-netpol",
  "networking.k8s.io/v1/NetworkPolicy/1password/onepassword-operator-netpol",
  "apps/v1/Deployment/1password/onepassword-connect",
  "v1/Service/1password/onepassword-connect",
  "networking.k8s.io/v1/NetworkPolicy/intel-device-plugin-operator/intel-device-plugin-operator-default-netpol",
  "networking.k8s.io/v1/NetworkPolicy/intel-device-plugin-operator/intel-device-plugin-controller-netpol",
  "networking.k8s.io/v1/NetworkPolicy/cert-manager/cert-manager-netpol",
  "networking.k8s.io/v1/NetworkPolicy/cert-manager/cert-manager-controller-egress-netpol",
  "networking.k8s.io/v1/NetworkPolicy/cert-manager/cert-manager-webhook-ingress-netpol",
  "networking.k8s.io/v1/NetworkPolicy/cert-manager/trust-manager-webhook-ingress-netpol",
  "networking.k8s.io/v1/NetworkPolicy/node-feature-discovery/node-feature-discovery-netpol",
  "networking.k8s.io/v1/NetworkPolicy/mc-router/mc-router-netpol",
  "networking.k8s.io/v1/NetworkPolicy/kueue-system/kueue-system-netpol",
  "networking.k8s.io/v1/NetworkPolicy/postgres-operator/postgres-operator-netpol",
  "v1/ConfigMap/kube-system/coredns",
  "v1/ServiceAccount/node-tuning/ci-ram-pool",
  "apps/v1/DaemonSet/node-tuning/ci-ram-pool",
  "rbac.authorization.k8s.io/v1/Role/woodpecker-ci/ci-ram-pool-route",
  "rbac.authorization.k8s.io/v1/RoleBinding/woodpecker-ci/ci-ram-pool-route",
  "networking.k8s.io/v1/NetworkPolicy/node-tuning/ci-ram-pool-netpol",
  ...["openebs", "prometheus", "minecraft-tsmc", "velero", "seaweedfs"].map(
    (namespace) =>
      `onepassword.com/v1/OnePasswordItem/${namespace}/dockerhub-pull-${namespace}`,
  ),
];

const prometheusRules: readonly [namespace: string, name: string][] = [
  ["woodpecker", "woodpecker"],
  ["buildkitd", "buildkitd"],
  ["prometheus", "alerting-control"],
  ["home", "homeassistant"],
  ["velero", "velero"],
  ["argocd", "argocd"],
  ["prometheus", "resource-monitoring"],
  ["prometheus", "zfs-monitoring"],
  ["prometheus", "smartctl"],
  ["prometheus", "nvme"],
  ["prometheus", "ci-ram-pool"],
  ["media", "qbittorrent"],
  ["media", "media"],
  ["s3-static-sites", "static-sites"],
  ["prometheus", "service-probes"],
  ["prometheus", "alert-dashboard"],
  ["prometheus", "merge"],
  ["prometheus", "flags"],
  ["prometheus", "errors"],
  ["seaweedfs", "seaweedfs"],
  ["prometheus", "cluster-pki"],
  ["prometheus", "mail"],
  ["prometheus", "pq-key-exchange"],
  ["prometheus", "site-health"],
  ["prometheus", "apple-asc"],
  ["prometheus", "web-insights"],
  ["prometheus", "artifacts"],
  ["prometheus", "charts"],
  ["prometheus", "scout"],
  ["tasknotes", "tasknotes"],
  ["prometheus", "cluster-hygiene"],
  ["kube-system", "etcd-custom"],
  ["kube-system", "network-policy-enforcement"],
  ["prometheus", "zfs-maintenance"],
  ["temporal", "temporal"],
  ["media", "streambot"],
  ["arcade", "arcade-goal"],
  ["prometheus", "llm"],
  ["prometheus", "object-storage-cost"],
  ["prometheus", "ops-snapshot"],
  ["prometheus", "storm-brain"],
  ["prometheus", "minecraft-tsmc"],
  ["prometheus", "external-accounts"],
  ["prometheus", "pinterest-ads"],
  ["prometheus", "r2-cost"],
  ["prometheus", "first-party-consoles"],
  ["prometheus", "starlight-karma-bot"],
  // Release-expiry alerts exist only while a launcher release is published.
  ...(parsePublicationRecord(launcherPublication).release === null
    ? []
    : ([["prometheus", "glitter-launcher-release"]] satisfies [
        string,
        string,
      ][])),
];

const nodeExporters = [
  "smartctl",
  "nvme-metrics",
  "zfs-snapshots",
  "zfs-zpool",
];

const grafanaDashboards = [
  "alert-dashboard",
  "ai-provider-dashboard",
  "buildkitd-dashboard",
  "ci-capacity-dashboard",
  "discord-plays-dashboard",
  "external-accounts-dashboard",
  "feature-flags-dashboard",
  "minecraft-tsmc-dashboard",
  "network-policy-enforcement-dashboard",
  "scout-for-lol-dashboard",
  "scout-for-lol-durable-dashboard",
  "smartctl-dashboard",
  "static-site-probes-dashboard",
  "streambot-dashboard",
  "streambot-voice-dashboard",
  "streambot-web-dashboard",
  "tasknotes-dashboard",
  "temporal-dashboard",
  "velero-dashboard",
  "web-insights-dashboard",
  "zfs-dashboard",
];

const CLUSTER_OBSERVABILITY_INVENTORY = [
  "v1/ConfigMap/prometheus/prometheus-auth-gateway-config",
  "v1/ConfigMap/prometheus/alertmanager-auth-gateway-config",
  "monitoring.coreos.com/v1/PodMonitor/woodpecker/woodpecker-server",
  "monitoring.coreos.com/v1/PodMonitor/kube-system/kube-network-policies",
  "monitoring.coreos.com/v1/PodMonitor/promtail/promtail",
  "monitoring.coreos.com/v1/PodMonitor/pyroscope/pyroscope",
  "monitoring.coreos.com/v1/PodMonitor/cloudflare-operator-system/cloudflared",
  "monitoring.coreos.com/v1/ServiceMonitor/buildkitd/buildkitd-service-monitor",
  "monitoring.coreos.com/v1/ServiceMonitor/loki/loki-service-monitor",
  "monitoring.coreos.com/v1/ServiceMonitor/tempo/tempo-service-monitor",
  "monitoring.coreos.com/v1/ServiceMonitor/kueue-system/kueue-controller-manager-metrics",
  "v1/Service/mc-router/mc-router-metrics",
  "monitoring.coreos.com/v1/ServiceMonitor/mc-router/mc-router-service-monitor",
  ...prometheusRules.map(
    ([namespace, name]) =>
      `monitoring.coreos.com/v1/PrometheusRule/${namespace}/prometheus-${name}-rules`,
  ),
  ...nodeExporters.flatMap((exporter) => [
    `v1/ServiceAccount/prometheus/${exporter}-service-account`,
    `v1/ConfigMap/prometheus/${exporter === "smartctl" ? "smartmon" : exporter}-script`,
    `apps/v1/DaemonSet/prometheus/${exporter}-collector`,
    `networking.k8s.io/v1/NetworkPolicy/prometheus/${exporter}-collector-netpol`,
  ]),
  "v1/ServiceAccount/prometheus/kubernetes-event-exporter",
  "rbac.authorization.k8s.io/v1/ClusterRole/argocd/kubernetes-event-exporter",
  "rbac.authorization.k8s.io/v1/ClusterRoleBinding/argocd/kubernetes-event-exporter",
  "v1/ConfigMap/prometheus/kubernetes-event-exporter-config",
  "apps/v1/Deployment/prometheus/kubernetes-event-exporter",
  "networking.k8s.io/v1/NetworkPolicy/prometheus/kubernetes-event-exporter-netpol",
  "v1/ConfigMap/loki/loki-alert-rules",
  "networking.k8s.io/v1/NetworkPolicy/promtail/promtail-netpol",
  "networking.k8s.io/v1/NetworkPolicy/alloy/alloy-netpol",
  ...grafanaDashboards.map((name) => `v1/ConfigMap/prometheus/${name}`),
];

const INVENTORIES: Readonly<Record<string, readonly string[]>> = {
  [CLUSTER_ADMISSION_CHART]: CLUSTER_ADMISSION_INVENTORY,
  [CLUSTER_PLATFORM_CHART]: CLUSTER_PLATFORM_INVENTORY,
  [CLUSTER_OBSERVABILITY_CHART]: CLUSTER_OBSERVABILITY_INVENTORY,
};

let charts: Map<string, Manifest[]>;
beforeAll(async () => {
  const app = new App();
  await setupCharts(app);
  charts = new Map(
    app.charts.map((chart) => [
      chart.node.id,
      z.array(ManifestSchema).parse(chart.toJson()),
    ]),
  );
});

function chartObjects(chart: string): Manifest[] {
  const objects = charts.get(chart);
  if (objects === undefined) throw new Error(`Chart ${chart} was not rendered`);
  return objects;
}

describe("cluster baseline charts", () => {
  test("grants Media TokenReview only to its API service account", () => {
    const cluster = chartObjects(CLUSTER_PLATFORM_CHART);
    const role = cluster.find(
      ({ kind, metadata }) =>
        kind === "ClusterRole" && metadata.name === "media-token-review",
    );
    const binding = cluster.find(
      ({ kind, metadata }) =>
        kind === "ClusterRoleBinding" && metadata.name === "media-token-review",
    );
    expect(role?.["rules"]).toEqual([
      {
        apiGroups: ["authentication.k8s.io"],
        resources: ["tokenreviews"],
        verbs: ["create"],
      },
    ]);
    expect(binding).toMatchObject({
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "ClusterRole",
        name: "media-token-review",
      },
      subjects: [
        { kind: "ServiceAccount", name: "media-api", namespace: "media" },
      ],
    });
  });

  test("the switch names every baseline chart exactly once", () => {
    expect([...BASELINE_CHART_APPLICATIONS].sort()).toEqual(
      Object.keys(INVENTORIES).sort(),
    );
    expect(BASELINE_CHART_NAMESPACE).toBe("argocd");
    for (const chart of BASELINE_CHART_APPLICATIONS)
      expect(new Set(INVENTORIES[chart]).size).toBe(INVENTORIES[chart]?.length);
  });

  test.each(BASELINE_CHART_APPLICATIONS)(
    "%s renders exactly its inventory",
    (chart) => {
      expect(
        chartObjects(chart)
          .map((manifest) => objectKey(manifest))
          .sort(),
      ).toEqual([...(INVENTORIES[chart] ?? [])].sort());
    },
  );

  test.each(BASELINE_CHART_APPLICATIONS)(
    "%s renders every object byte-identically to the root chart",
    (chart) => {
      const root = new Map(
        chartObjects(ROOT_CHART).map((manifest) => [
          objectKey(manifest),
          manifest,
        ]),
      );
      for (const manifest of chartObjects(chart)) {
        const key = objectKey(manifest);
        expect(root.has(key), `${key} is not rendered by the root chart`).toBe(
          true,
        );
        expect(manifest, key).toStrictEqual(root.get(key));
      }
    },
  );

  test("baseline charts never render ArgoCD Applications", () => {
    for (const chart of BASELINE_CHART_APPLICATIONS)
      expect(
        chartObjects(chart).filter(
          (manifest) => manifest.kind === "Application",
        ),
      ).toEqual([]);
  });

  test("the inventories cover every root object they claim once", () => {
    const claimed = BASELINE_CHART_APPLICATIONS.flatMap(
      (chart) => INVENTORIES[chart] ?? [],
    );
    expect(new Set(claimed).size).toBe(claimed.length);
    const root = new Set(
      chartObjects(ROOT_CHART).map((manifest) => objectKey(manifest)),
    );
    expect(claimed.filter((key) => !root.has(key))).toEqual([]);
  });
});

describe("require-image-digests.sjer.red admission policy", () => {
  test("renders Policy (-30) and Phase 1 Audit+Warn Binding (-29) with kube-system exclusion and CEL rules", () => {
    const manifests = renderAdmissionPolicies(createRequireImageDigestsPolicy);
    expect(manifests.map((manifest) => manifest.kind)).toEqual([
      "ValidatingAdmissionPolicy",
      "ValidatingAdmissionPolicyBinding",
    ]);
    for (const manifest of manifests) {
      expect(manifest.metadata.name).toBe(REQUIRE_IMAGE_DIGESTS_POLICY);
      expect(manifest.metadata.namespace).toBeUndefined();
      expect(
        manifest.metadata.annotations["argocd.argoproj.io/sync-wave"],
      ).toBe(manifest.kind.endsWith("Binding") ? "-29" : "-30");
    }

    const [policy, binding] = manifests;
    expect(binding?.spec).toEqual({
      policyName: REQUIRE_IMAGE_DIGESTS_POLICY,
      validationActions: ["Audit", "Warn"],
    });

    const spec = JSON.stringify(policy?.spec);
    expect(spec).toContain('"failurePolicy":"Fail"');
    expect(spec).toContain('"values":["kube-system"]');
    expect(spec).toContain('"resources":["pods","pods/ephemeralcontainers"]');
    expect(spec).toContain('"name":"not-mirror-pod"');
    expect(spec).toContain('"name":"not-terminating"');
    for (const field of [
      "containers",
      "initContainers",
      "ephemeralContainers",
    ]) {
      expect(spec).toContain(`object.spec.${field}.all(`);
    }
    expect(spec).toContain("c.image.matches('^.+@sha256:[a-f0-9]{64}$')");
    expect(spec).toContain("!c.image.contains(':latest@')");
  });
});
