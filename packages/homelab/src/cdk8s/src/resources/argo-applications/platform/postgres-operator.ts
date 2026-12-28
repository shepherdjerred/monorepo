import type { Chart } from "cdk8s";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { Namespace } from "cdk8s-plus-31";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import type { HelmValuesForChart } from "@shepherdjerred/homelab/cdk8s/src/misc/typed-helm-parameters.ts";
import {
  POSTGRES_CLUSTER_NAME_LABEL,
  POSTGRES_OPERATOR_CLUSTER_LABELS,
} from "@shepherdjerred/homelab/cdk8s/src/resources/postgres/cluster-label.ts";
import {
  dnsEgressRule,
  kubernetesApiEgressRule,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { helmApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";
import { catalogPin } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/image-pins.ts";

export function createPostgresOperatorNamespace(chart: Chart): void {
  new Namespace(chart, "postgres-operator-namespace", {
    metadata: {
      name: "postgres-operator",
    },
  });
}

/**
 * Zalando postgres-operator manages clusters via the Kubernetes API and
 * connects to managed Spilo pods across all namespaces on SQL (5432) and
 * Patroni's REST API (8008).
 */
export function createPostgresOperatorNetworkPolicy(chart: Chart): void {
  new KubeNetworkPolicy(chart, "postgres-operator-netpol", {
    metadata: {
      name: "postgres-operator-netpol",
      namespace: "postgres-operator",
    },
    spec: {
      podSelector: {},
      policyTypes: ["Ingress", "Egress"],
      ingress: [],
      egress: [
        dnsEgressRule(),
        kubernetesApiEgressRule(),
        {
          to: [
            {
              namespaceSelector: {},
              podSelector: {
                matchExpressions: [
                  { key: POSTGRES_CLUSTER_NAME_LABEL, operator: "Exists" },
                ],
              },
            },
          ],
          ports: [tcp(5432), tcp(8008)],
        },
      ],
    },
  });
}

export function createPostgresOperatorApp(chart: Chart) {
  createPostgresOperatorNamespace(chart);
  createPostgresOperatorNetworkPolicy(chart);

  const postgresOperatorValues: HelmValuesForChart<"postgres-operator"> = {
    image: {
      tag: catalogPin("zalando/postgres-operator"),
    },
    configGeneral: {
      docker_image: `ghcr.io/zalando/spilo-18:${catalogPin("zalando/spilo-18")}`,
      // Postgres Operator v2 defaults to ConfigMaps for Patroni's DCS. Keep the
      // migration explicit so a future chart default cannot move clusters back
      // to the deprecated Endpoints-backed DCS.
      kubernetes_use_configmaps: true,
      // Seven single-instance databases share the production node. Keep their
      // reconciliation serial to limit disruption.
      workers: 1,
    },
    configMajorVersionUpgrade: {
      // Publish desired major pins together, then run each matching live
      // upgrade only after its independent restore and maintenance checks.
      // "manual" would run the upgrade as soon as its manifest changes.
      major_version_upgrade_mode: "off",
    },
    configKubernetes: {
      // Since we have a single-node cluster, reduce resource requirements
      cluster_labels: { ...POSTGRES_OPERATOR_CLUSTER_LABELS },
      cluster_name_label: POSTGRES_CLUSTER_NAME_LABEL,
      enable_cross_namespace_secret: true,
      // Single-node cluster: the operator's PDBs (minAvailable=1 on 1-replica
      // postgres clusters) can never be satisfied, so they permanently block
      // node drains — the 2026-06-12 Talos upgrade hung evicting the
      // single-node Bugsink and Temporal PostgreSQL clusters until these PDBs
      // were deleted by hand.
      enable_pod_disruption_budget: false,
    },
    configPatroni: {
      // Configure Patroni for single-node setup
      enable_patroni_failsafe_mode: true,
    },
    // Resource configuration for single-node deployment
    resources: {
      limits: {
        cpu: "500m",
        memory: "500Mi",
      },
      // Measured p95 working set (7d, 2026-10-31) is 52Mi.
      requests: {
        cpu: "100m",
        memory: "64Mi",
      },
    },
  };

  return helmApplication(chart, {
    name: "postgres-operator",
    namespace: "postgres-operator",
    chart: "postgres-operator",
    // https://github.com/zalando/postgres-operator
    repoUrl:
      "https://opensource.zalando.com/postgres-operator/charts/postgres-operator",
    targetRevision: versions["postgres-operator"],
    // `inherited_labels` is a valid postgres-operator config key, but the chart
    // ships it commented-out in values.yaml, so the generated
    // HelmValuesForChart<"postgres-operator"> type omits it. Merge it in at the
    // untyped ArgoCD valuesObject boundary (no type assertion). The operator then
    // copies the backup label pair from each Postgresql CR's
    // metadata.labels onto its pgdata PVC.
    uncheckedValuesObject: {
      ...postgresOperatorValues,
      configKubernetes: {
        ...postgresOperatorValues.configKubernetes,
        inherited_labels: ["velero.io/backup", "velero.io/exclude-from-backup"],
      },
    },
    ignoreDifferences: [
      {
        group: "apiextensions.k8s.io",
        kind: "CustomResourceDefinition",
        jsonPointers: ["/status", "/spec/versions/0/schema/openAPIV3Schema"],
      },
      {
        group: "acid.zalan.do",
        kind: "OperatorConfiguration",
        jsonPointers: [
          "/status",
          // The operator adds this field at runtime by copying from kubernetes.enable_cross_namespace_secret
          "/configuration/enable_cross_namespace_secret",
        ],
      },
    ],
    syncPolicy: {
      automated: { enabled: true, selfHeal: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
