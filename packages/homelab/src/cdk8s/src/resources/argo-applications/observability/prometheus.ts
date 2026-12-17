import type { Chart } from "cdk8s";
import { tailnetService } from "homelab/src/platform-model.ts";
import { Size } from "cdk8s";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { NVME_STORAGE_CLASS } from "@shepherdjerred/homelab/cdk8s/src/misc/storage/storage-classes.ts";
import {
  CI_NODE_TOLERATION,
  PROD_NODE_INTERNAL_IP,
} from "@shepherdjerred/homelab/cdk8s/src/misc/nodes.ts";
import {
  CI_IO_OBSERVABILITY_VALUES,
  createGrafanaValues,
  type PrometheusValuesWithBlackbox,
} from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/observability/grafana-values.ts";
import { createPrometheusResources } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/observability/prometheus-resources.ts";
import { createPrometheusExporters } from "@shepherdjerred/homelab/cdk8s/src/resources/cluster-baseline/observability.ts";
import { BLACKBOX_MODULES } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/blackbox-modules.ts";
import { ALERTMANAGER_MAIL_SMTP_TLS } from "@shepherdjerred/homelab/cdk8s/src/resources/mail/mail-smtp.ts";
import { HOMELAB_CA_BUNDLE } from "@shepherdjerred/ops-model/kubernetes/homelab-ca.ts";
import {
  ALERTMANAGER_GATEWAY_PORT,
  createMonitoringAuthGateways,
  PROMETHEUS_GATEWAY_PORT,
} from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/observability/monitoring-auth-gateways.ts";
import { ALERTMANAGER_EMAIL_TEMPLATE_HELM_ESCAPED } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/observability/alertmanager-email-template.ts";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/shared.ts";
import { helmApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";
import {
  INCIDENT_ALERTMANAGER_PATH,
  INCIDENT_ALERT_RECEIVER,
  INCIDENTS_ROUTE,
} from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/observability/incidents-alerts.ts";

const ALERT_DASHBOARD_SERVICE_URL =
  "http://alert-dashboard-alert-dashboard-service.alert-dashboard.svc.cluster.local:7341";
const ALERTMANAGER_GLOBAL = {
  resolve_timeout: "5m",
  smtp_from: "Hub Alerts <alerts@sjer.red>",
  smtp_auth_username: "alertmanager",
  smtp_auth_password_file:
    "/etc/alertmanager/secrets/alertmanager-mail-smtp/SMTP_PASSWORD",
  smtp_smarthost: ALERTMANAGER_MAIL_SMTP_TLS.smtp_smarthost,
  smtp_require_tls: ALERTMANAGER_MAIL_SMTP_TLS.smtp_require_tls,
  smtp_tls_config: ALERTMANAGER_MAIL_SMTP_TLS.smtp_tls_config,
};

const INHIBITED_TEMPORAL_ACTIVITY_ALERTS = [
  "TemporalWorkflowActivityFailing",
  "TemporalActivityRetriesExhausted",
].join("|");

const OPERATOR_EMAIL_CONFIGS = [
  {
    send_resolved: false,
    to: "alerts@sjer.red",
    headers: {
      Subject: escapePrometheusTemplate('{{ template "ops.email.subject" . }}'),
    },
    html: escapePrometheusTemplate('{{ template "ops.email.html" . }}'),
    text: escapePrometheusTemplate('{{ template "ops.email.text" . }}'),
  },
];

function alertmanagerWebhookConfigs(
  alertDashboardSecretName: string,
  path = "/internal/v1/alertmanager/events",
) {
  return [
    {
      send_resolved: true,
      max_alerts: 100,
      url: `${ALERT_DASHBOARD_SERVICE_URL}${path}`,
      http_config: {
        authorization: {
          type: "Bearer",
          credentials_file: `/etc/alertmanager/secrets/${alertDashboardSecretName}/WEBHOOK_TOKEN`,
        },
      },
    },
  ];
}

function alertmanagerReceivers(alertDashboardSecretName: string) {
  return [
    {
      name: "null",
    },
    {
      name: "alerts",
      webhook_configs: alertmanagerWebhookConfigs(alertDashboardSecretName),
      // Hub (`alert-dashboard`) owns incident opening emails for ordinary
      // warning and critical alerts via its SQLite outbox (`alert-dashboard-email-enabled`).
      // Keeping `email_configs` off this receiver ensures each alert mails once
      // through Hub rather than twice; `mail-fallback` below retains direct
      // mail STARTTLS delivery for alerts that diagnose Hub or its webhook.
    },
    {
      // Routine household warnings (vacuums, litter, feeders, batteries) enter
      // the Alerts ledger for the House tab without sending
      // email; critical household faults fall through to `alerts` above.
      name: "alerts-ledger-only",
      webhook_configs: alertmanagerWebhookConfigs(alertDashboardSecretName),
    },
    {
      // Reports on the webhook, so it must not depend on the webhook.
      name: "mail-fallback",
      email_configs: OPERATOR_EMAIL_CONFIGS,
    },
    {
      // Hub's Incidents module opens, attaches to, and clears incidents from
      // the curated alerts `INCIDENTS_ROUTE` sends here.
      name: INCIDENT_ALERT_RECEIVER,
      webhook_configs: alertmanagerWebhookConfigs(
        alertDashboardSecretName,
        INCIDENT_ALERTMANAGER_PATH,
      ),
    },
  ];
}

export async function createPrometheusApp(chart: Chart) {
  const removedAgentTaskAggregateRoute = {
    receiver: "null",
    // These alert names belonged to the removed hourly aggregate timeout
    // watcher. Keep stale rules/metrics from notifying while the new per-run
    // TemporalWorkflowFailed route remains the sole Temporal failure source.
    matchers: ['alertname =~ "TemporalAgentTask(TimingOut|TimeoutScanFailed)"'],
    group_by: ["alertname"],
  };
  const {
    alertDashboardSecrets,
    alertmanagerMailSmtp,
    prometheusSecrets,
    monitoringApiAuth,
  } = createPrometheusResources(chart);
  const monitoringAuthGateways = createMonitoringAuthGateways(
    chart,
    monitoringApiAuth,
  );

  await createPrometheusExporters(chart);

  // Note: Some configurations bypass type checking due to incomplete generated types
  const prometheusValues: PrometheusValuesWithBlackbox = {
    global: { imagePullSecrets: [{ name: "dockerhub-pull-prometheus" }] },
    // Enable blackbox-exporter for HTTP probing of static sites
    "prometheus-blackbox-exporter": {
      enabled: true,
      resources: {
        requests: { cpu: "20m", memory: "64Mi" },
      },
      config: {
        modules: BLACKBOX_MODULES,
      },
    },
    // Tune default alert rules that are too sensitive for homelab
    customRules: {
      // CPUThrottlingHigh default is 25% for 15m - too sensitive for homelab workloads
      // Many containers have low CPU limits and throttle briefly under load
      CPUThrottlingHigh: {
        for: "30m",
        severity: "info",
      },
    },
    defaultRules: {
      disabled: {
        // Replaced by the local firing-only rule. The chart default also
        // considers pending info alerts, which makes this control signal noisy.
        InfoInhibitor: true,
        // Both overcommit rules sum requests of every non-terminal pod,
        // including Kueue SchedulingGated woodpecker-ci pods that hold no
        // node capacity, so a queued CI burst reads as overcommit while the
        // requests of running pods sit far below allocatable. The
        // production wake-capacity and Kueue backlog rules cover the real
        // failure modes.
        KubeCPUOvercommit: true,
        KubeMemoryOvercommit: true,
        // A fixed 500/s major-fault threshold is below liskov's normal CI
        // rate (~3,500/s) and fired 109 times in 14 days while memory PSI
        // stayed under 0.13%. HighMemoryPressure, LowMemoryAvailable and the
        // per-node memory rules measure actual memory shortage instead.
        NodeMemoryMajorPagesFaults: true,
        // Replaced by repo-owned EtcdHighFragmentation (< 0.2 for 1h in
        // rules/platform/etcd-custom.ts). Upstream's < 0.5 threshold compares
        // live bytes against BoltDB's high-water mmap file size rather than the
        // 2 GiB backend quota, flapping whenever compaction shrinks live keys
        // below half of a prior ~400 MiB peak.
        etcdDatabaseHighFragmentationRatio: true,
      },
    },
    kubeProxy: {
      // disable components that fail
      // https://github.com/prometheus-operator/kube-prometheus/issues/718
      enabled: false,
    },
    kubeScheduler: {
      // disable components that fail
      // https://github.com/prometheus-operator/kube-prometheus/issues/718
      enabled: false,
    },
    kubeControllerManager: {
      // disable components that fail
      // https://github.com/prometheus-operator/kube-prometheus/issues/718
      enabled: false,
    },
    kubeEtcd: {
      // Talos runs etcd as a host service, not a kube-system pod, so the
      // chart's selector-based Service can never find it and the etcd
      // dashboard/alerts had no data. Scrape torvalds directly; the Talos
      // patch src/talos/torvalds/patches/etcd-metrics.yaml makes etcd serve
      // metrics on http://0.0.0.0:2381 (the chart's default port/scheme).
      endpoints: [PROD_NODE_INTERNAL_IP],
    },
    // cAdvisor owns the unique 10-second pod-parent counters. The normal
    // kube-state-metrics scrape adds Woodpecker identity/link metadata; missing
    // joins remain explicit in the recording rules rather than accelerating the
    // full cluster-wide metadata endpoint.
    ...CI_IO_OBSERVABILITY_VALUES,
    grafana: createGrafanaValues(prometheusSecrets.name),
    prometheusOperator: {
      resources: {
        requests: { cpu: "100m", memory: "128Mi" },
      },
      admissionWebhooks: {
        patch: {
          ttlSecondsAfterFinished: 300,
          resources: {
            requests: { cpu: "10m", memory: "64Mi" },
          },
        },
      },
      prometheusConfigReloader: {
        resources: {
          requests: { cpu: "10m", memory: "64Mi" },
        },
      },
    },
    nodeExporter: {
      operatingSystems: {
        linux: {
          enabled: true,
        },
        aix: {
          enabled: false,
        },
        darwin: {
          enabled: false,
        },
      },
    },
    alertmanager: {
      service: { targetPort: ALERTMANAGER_GATEWAY_PORT },
      templateFiles: {
        "ops-email.tmpl": ALERTMANAGER_EMAIL_TEMPLATE_HELM_ESCAPED,
      },
      alertmanagerSpec: {
        listenLocal: true,
        externalUrl: tailnetService("alertmanager").origin,
        // Alertmanager's active-alert state is in-memory only (the PVC persists
        // just nflog/silences), so when it dies mid-outage, resolve events for
        // alerts that clear during the gap are never sent and the Alerts ledger
        // incidents orphan as forever-"triggered". With only the chart-default
        // 200Mi request and NO limit, it had one of the worst OOM scores on the
        // node and was the kernel's preferred victim in the 2026-07-11 global-OOM
        // storms (OOMKilled x5, e.g. 06:07:15Z) — exactly when its resolves
        // matter most. A real request keeps its score low so it survives storms;
        // the limit keeps it from becoming a problem itself. The request is
        // the measured p95 working set (507Mi over 7d, 2026-10-31) plus a
        // margin.
        resources: {
          requests: {
            cpu: "50m",
            memory: "640Mi",
          },
          limits: {
            memory: "1Gi",
          },
        },
        storage: {
          volumeClaimTemplate: {
            metadata: {
              labels: {
                // Include the alertmanager PVC in Velero backups. The chart templates
                // volumeClaimTemplate metadata onto the PVC, same as prometheusSpec above.
                "velero.io/backup": "enabled",
                "velero.io/exclude-from-backup": "false",
              },
            },
            spec: {
              storageClassName: NVME_STORAGE_CLASS,
              accessModes: ["ReadWriteOnce"],
              resources: {
                requests: {
                  storage: Size.gibibytes(8).asString(),
                },
              },
              selector: null,
            },
          },
        },
        secrets: [alertDashboardSecrets.name, alertmanagerMailSmtp.name],
        // The cluster CA bundle for mail-fallback's STARTTLS verification.
        configMaps: [HOMELAB_CA_BUNDLE],
        volumes: [{ name: "auth-gateway-tmp", emptyDir: {} }],
        containers: [monitoringAuthGateways.alertmanagerContainer],
        logLevel: "debug",
      },
      config: {
        global: ALERTMANAGER_GLOBAL,
        inhibit_rules: [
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
            target_matchers: [
              `alertname =~ ${INHIBITED_TEMPORAL_ACTIVITY_ALERTS}`,
            ],
            equal: ["exported_namespace", "workflowType"],
          },
          {
            source_matchers: [
              "alertname = TemporalWorkflowFailed",
              "workflowType = runZfsMaintenanceWorkflow",
            ],
            target_matchers: ["alertname = ZfsMaintenanceFailed"],
          },
        ],
        templates: ["/etc/alertmanager/config/*.tmpl"],
        receivers: alertmanagerReceivers(alertDashboardSecrets.name),
        route: {
          group_by: ["namespace", "alertname"],
          group_wait: "30s",
          group_interval: "5m",
          repeat_interval: "12h",
          receiver: "alerts",
          routes: [
            // First, and `continue: true`: the curated alerts also reach
            // every route below, so ledger, mail and suppression are unchanged.
            INCIDENTS_ROUTE,
            {
              receiver: "mail-fallback",
              matchers: ['alert_dashboard_fallback = "true"'],
            },
            {
              // The Alerts webhook is the dashboard itself, so its own
              // namespace must retain an independent notification path while
              // that service is unavailable. This covers Kubernetes rollout
              // alerts and blackbox probe failures in addition to the explicit
              // AlertDashboard* rules above. Constrained to warning/critical so
              // it cannot outrun the info/Watchdog suppression routes below by
              // matching first — an info-level alert in this namespace must
              // still land on the null receiver.
              receiver: "mail-fallback",
              matchers: [
                'namespace = "alert-dashboard"',
                'severity =~ "critical|warning"',
              ],
            },
            {
              // AlertmanagerFailedToSendAlerts (single instance) and
              // AlertmanagerClusterFailedToSendAlerts (all instances, critical)
              // both fire once per failed notification integration — they
              // have historically fired together for this cluster (see
              // packages/docs/archive/homelab-audits/2026-04-04_homelab-health-audit-2.md).
              // Only route the webhook integration's failures here — that's
              // the one this fallback exists to diagnose. Email-integration
              // failures must stay on the normal Alerts receiver: routing a
              // "mail SMTP is broken" diagnostic through mail SMTP itself would
              // mean it never arrives.
              receiver: "mail-fallback",
              matchers: [
                'alertname =~ "AlertmanagerFailedToSendAlerts|AlertmanagerClusterFailedToSendAlerts"',
                'integration = "webhook"',
              ],
            },
            {
              // Prometheus-to-Alertmanager connectivity alerts diagnose the
              // webhook delivery path itself and cannot be delivered through
              // it. Deliberately an explicit alertname list, not `Alertmanager.*`
              // — that wildcard would also capture unrelated cluster/config
              // health alerts (e.g. AlertmanagerConfigInconsistent) that have
              // nothing to do with notification delivery and should notify
              // through the normal Alerts receiver like any other alert.
              receiver: "mail-fallback",
              matchers: [
                'alertname =~ "PrometheusErrorSendingAlertsTo.*|PrometheusNotConnectedToAlertmanagers"',
              ],
            },
            {
              receiver: "null",
              matchers: ['alertname = "Watchdog"'],
            },
            {
              // InfoInhibitor is used internally to suppress info-level alerts, don't page for it
              receiver: "null",
              matchers: ['alertname = "InfoInhibitor"'],
            },
            {
              // Route info-level alerts to null receiver (don't page for informational alerts)
              receiver: "null",
              matchers: ['severity = "info"'],
            },
            {
              // Silence PDB alerts for postgres-operator critical-op PDBs
              // These PDBs only match pods during critical operations, so Total=0 is expected
              receiver: "null",
              matchers: [
                'alertname = "KubePdbNotEnoughHealthyPods"',
                'poddisruptionbudget =~ ".*-critical-op-pdb"',
              ],
            },
            {
              // Silence KubeJobFailed for Woodpecker CI jobs — a failed PR build is a
              // normal outcome, already surfaced in Woodpecker and as a GitHub commit
              // status. Job failures in every other namespace still page.
              receiver: "null",
              matchers: [
                'alertname = "KubeJobFailed"',
                'namespace = "woodpecker"',
              ],
            },
            removedAgentTaskAggregateRoute,
            {
              // Routine household chores record in the ledger without sending
              // email; critical household faults fall through to `alerts`.
              receiver: "alerts-ledger-only",
              matchers: ['category = "household"', 'severity = "warning"'],
            },
            {
              // CI capacity trends (the RAM workspace pool's full share, and
              // its occupancy above its memory reservation) are reviewed from
              // the ledger; they need no email.
              receiver: "alerts-ledger-only",
              matchers: ['category = "ci-capacity"', 'severity = "warning"'],
            },
            {
              // Route critical and warning alerts to the Alerts ledger and email.
              receiver: "alerts",
              matchers: ['severity =~ "critical|warning"'],
            },
          ],
        },
      },
    },
    // Configure node_exporter to enable textfile collector for all monitoring services
    // Collects metrics from: SMART, OS info, NTPD, NVMe, ZFS snapshots, ZFS zpools

    "prometheus-node-exporter": {
      // Node metrics must cover the CI-only node (liskov) too.
      tolerations: [CI_NODE_TOLERATION],
      resources: {
        requests: { cpu: "10m", memory: "64Mi" },
      },
      extraArgs: [
        "--collector.textfile.directory=/host/var/lib/node_exporter/textfile_collector",
      ],

      extraHostVolumeMounts: [
        {
          name: "textfile-collector",
          hostPath: "/var/lib/node_exporter/textfile_collector",
          mountPath: "/host/var/lib/node_exporter/textfile_collector",
          readOnly: true,
          mountPropagation: "HostToContainer",
        },
      ],

      prometheus: {
        monitor: {
          relabelings: [
            {
              sourceLabels: ["__meta_kubernetes_pod_node_name"],
              targetLabel: "node",
              action: "replace",
            },
          ],
        },
      },
    },
    prometheus: {
      service: { targetPort: PROMETHEUS_GATEWAY_PORT },
      prometheusSpec: {
        listenLocal: true,
        externalUrl: tailnetService("prometheus").origin,
        retention: "365d", // Keep data for 1 year
        retentionSize: "200GB", // Safety limit - keep headroom below PVC usage alerts
        // Baseline request so Prometheus isn't BestEffort (first evicted under
        // memory pressure). Sized from anonymous memory, not working set: over
        // 14 days (2026-11-08) RSS was p95 2.57Gi / max 3.06Gi, while the
        // working set (p95 5.4Gi, spikes to ~26.6Gi on compaction and large
        // queries) is mostly reclaimable TSDB mmap page cache. Deliberately no
        // limit.
        resources: {
          requests: {
            cpu: "200m",
            memory: "3584Mi",
          },
        },
        // Required so Tempo's metrics-generator can push service-graph,
        // span-metrics, and local-blocks samples to Prometheus via remote_write.
        enableRemoteWriteReceiver: true,
        storageSpec: {
          volumeClaimTemplate: {
            metadata: {
              labels: {
                "velero.io/backup": "disabled",
                "velero.io/exclude-from-backup": "true",
              },
            },
            spec: {
              storageClassName: NVME_STORAGE_CLASS,
              accessModes: ["ReadWriteOnce"],
              resources: {
                requests: {
                  storage: Size.gibibytes(256).asString(),
                },
              },
              selector: null,
            },
          },
        },
        secrets: [prometheusSecrets.name],
        volumes: [{ name: "auth-gateway-tmp", emptyDir: {} }],
        containers: monitoringAuthGateways.prometheusContainers,
        additionalScrapeConfigs: [
          {
            job_name: "hass",
            scrape_interval: "60s",
            metrics_path: "/api/prometheus",
            authorization: {
              credentials_file: `/etc/prometheus/secrets/${prometheusSecrets.name}/HOMEASSISTANT_TOKEN`,
            },
            scheme: "http",
            static_configs: [
              {
                targets: ["home-homeassistant-service.home:8123"],
              },
            ],
          },
        ],
      },
    },
  };

  return helmApplication(chart, {
    name: "prometheus",
    namespace: "prometheus",
    chart: "kube-prometheus-stack",
    // https://github.com/prometheus-community/helm-charts/
    repoUrl: "https://prometheus-community.github.io/helm-charts",
    targetRevision: versions["kube-prometheus-stack"],
    // Checked as PrometheusValuesWithBlackbox, which widens the generated
    // type where it is incomplete, so it is not assignable to the chart's own.
    uncheckedValuesObject: prometheusValues,
    ignoreDifferences: [
      {
        group: "",
        kind: "Secret",
        name: "prometheus-grafana",
        namespace: "prometheus",
        jsonPointers: ["/data/admin-password"],
      },
      {
        group: "apps",
        kind: "StatefulSet",
        name: "prometheus-grafana",
        namespace: "prometheus",
        jsonPointers: ["/spec/template/metadata/annotations/checksum~1secret"],
      },
    ],
    syncPolicy: {
      // Prune chart-owned resources retired by changes such as switching the
      // renderer from its generated Secret to the shared 1Password Secret.
      automated: { enabled: true, prune: true, selfHeal: true },
      syncOptions: ["CreateNamespace=true", "ServerSideApply=true"],
    },
  });
}
