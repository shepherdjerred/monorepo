import type { Chart } from "cdk8s";
import { tailnetService } from "homelab/src/platform-model.ts";
import type { OnePasswordItem } from "@shepherdjerred/homelab/cdk8s/generated/imports/onepassword.com.ts";
import { createIngress } from "@shepherdjerred/homelab/cdk8s/src/misc/tailscale.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { createMonitoringApiAuth } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/observability/monitoring-auth-gateways.ts";
import { createPrometheusNetworkPolicies } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/observability/prometheus-network-policies.ts";

function createPrometheusIngresses(chart: Chart): void {
  createIngress(chart, "alertmanager-ingress", {
    namespace: "prometheus",
    service: "prometheus-kube-prometheus-alertmanager",
    port: 9093,
    hosts: [tailnetService("alertmanager")],
    proxyClass: "medium",
    probePath: "/-/healthy",
  });

  createIngress(chart, "prometheus-ingress", {
    namespace: "prometheus",
    service: "prometheus-kube-prometheus-prometheus",
    port: 9090,
    hosts: [tailnetService("prometheus")],
    probePath: "/-/healthy",
  });
}

function createAlertmanagerMailSmtpSecret(chart: Chart): OnePasswordItem {
  return onePasswordSecret(
    chart,
    "alertmanager-mail-smtp-onepassword",
    "alertmanager-mail-smtp",
    { name: "alertmanager-mail-smtp", namespace: "prometheus" },
  );
}

/**
 * Homelab 1Password item backing `prometheus-secrets` (Grafana credentials and
 * `HOMEASSISTANT_TOKEN`). Shared by `alert-dashboard` for Home Assistant chore
 * actuation.
 */
export const PROMETHEUS_VAULT_ITEM_ID = "42fn7x3zaemfenz35en27thw5u";

const INHIBITED_TEMPORAL_ACTIVITY_ALERTS = [
  "TemporalWorkflowActivityFailing",
  "TemporalActivityRetriesExhausted",
].join("|");

export const ALERTMANAGER_INHIBIT_RULES = [
  {
    source_matchers: ["severity = critical"],
    target_matchers: ["severity =~ warning|info"],
    equal: ["namespace", "alertname"],
  },
  {
    source_matchers: ["severity = warning"],
    target_matchers: ["severity = info"],
    equal: ["namespace", "alertname"],
  },
  {
    source_matchers: ["alertname = InfoInhibitor"],
    target_matchers: ["severity = info"],
    equal: ["namespace"],
  },
  {
    target_matchers: ["alertname = InfoInhibitor"],
  },
  {
    source_matchers: ["alertname = TemporalWorkflowFailed"],
    target_matchers: ["alertname = TemporalScheduledCurrentFailure"],
    equal: ["exported_namespace", "schedule_id"],
  },
  {
    source_matchers: ["alertname = TemporalWorkflowFailed"],
    target_matchers: [`alertname =~ ${INHIBITED_TEMPORAL_ACTIVITY_ALERTS}`],
    equal: ["exported_namespace", "workflowType"],
  },
  {
    source_matchers: [
      "alertname = TemporalWorkflowFailed",
      "workflowType = runZfsMaintenanceWorkflow",
    ],
    target_matchers: ["alertname = ZfsMaintenanceFailed"],
  },
  {
    source_matchers: ["alertname = PVCProjectedFullWithin14Days"],
    target_matchers: ["alertname = PVCProjectedFullWithin60Days"],
    equal: ["namespace", "persistentvolumeclaim"],
  },
  {
    source_matchers: ["alertname = ZfsPVCStorageCritical"],
    target_matchers: ["alertname =~ ZfsPVCStorageHigh|PVCStorageHigh"],
    equal: ["namespace", "persistentvolumeclaim"],
  },
  {
    source_matchers: ["alertname = ZfsPVCStorageHigh"],
    target_matchers: ["alertname = PVCStorageHigh"],
    equal: ["namespace", "persistentvolumeclaim"],
  },
  {
    source_matchers: ["alertname = ZfsPoolCapacityCritical"],
    target_matchers: ["alertname = ZfsPoolCapacityHigh"],
    equal: ["node", "zpool_name"],
  },
];

/** Objects the root renders beside the Application; the `prometheus-companion` companion chart renders the same objects under transition rendering. */
export function createPrometheusResources(chart: Chart): {
  alertDashboardSecrets: OnePasswordItem;
  alertmanagerMailSmtp: OnePasswordItem;
  prometheusSecrets: OnePasswordItem;
  monitoringApiAuth: OnePasswordItem;
} {
  createPrometheusIngresses(chart);

  createIngress(chart, "grafana-ingress", {
    namespace: "prometheus",
    service: "prometheus-grafana",
    port: 80,
    hosts: [tailnetService("grafana")],
  });

  const alertDashboardSecrets = onePasswordSecret(
    chart,
    "alert-dashboard-secrets-onepassword",
    "alert-dashboard",
    { name: "alert-dashboard-secrets", namespace: "prometheus" },
  );

  const alertmanagerMailSmtp = createAlertmanagerMailSmtpSecret(chart);

  const prometheusSecrets = onePasswordSecret(
    chart,
    "grafana-secret-onepassword",
    PROMETHEUS_VAULT_ITEM_ID,
    { name: "prometheus-secrets", namespace: "prometheus" },
  );
  createPrometheusNetworkPolicies(chart);
  return {
    alertDashboardSecrets,
    alertmanagerMailSmtp,
    prometheusSecrets,
    monitoringApiAuth: createMonitoringApiAuth(chart),
  };
}
