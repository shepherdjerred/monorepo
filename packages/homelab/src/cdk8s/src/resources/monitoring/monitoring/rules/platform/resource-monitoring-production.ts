import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PROD_NODE_HOSTNAME } from "@shepherdjerred/homelab/cdk8s/src/misc/nodes.ts";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/shared.ts";

export function getProductionResourceMonitoringRuleGroups(): PrometheusRuleSpecGroups[] {
  return [
    {
      name: "resource-memory-monitoring-production",
      rules: [
        {
          alert: "ProductionNodeMemoryAvailableLow",
          annotations: {
            summary: "Production node has less than 16 GiB of available memory",
            description: escapePrometheusTemplate(
              "Production node {{ $labels.node }} is down to {{ $value | humanize1024 }}B of available memory, exhausting burst headroom for hosted workloads. Inspect top memory-consuming pods on {{ $labels.node }} before kubelet eviction begins.",
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            `max by (node) (node_memory_MemAvailable_bytes{node="${PROD_NODE_HOSTNAME}"}) < 17179869184`,
          ),
          for: "5m",
          labels: { severity: "warning" },
        },
        {
          alert: "ProductionNodeMemoryAvailableCritical",
          annotations: {
            summary: "Production node has less than 8 GiB of available memory",
            description: escapePrometheusTemplate(
              "Production node {{ $labels.node }} has only {{ $value | humanize1024 }}B of available memory, below the soft eviction threshold where workloads risk OOM kills and eviction. Inspect memory-heavy pods, recent OOM events, and active evictions on {{ $labels.node }} immediately.",
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            `max by (node) (node_memory_MemAvailable_bytes{node="${PROD_NODE_HOSTNAME}"}) < 8589934592`,
          ),
          for: "1m",
          labels: { severity: "critical" },
        },
        {
          alert: "ProductionNodeMemoryStallWarning",
          annotations: {
            summary: "Production node memory PSI full stall exceeds 5 percent",
            description: escapePrometheusTemplate(
              "Production node {{ $labels.node }} spent {{ $value | humanizePercentage }} of the last 5 minutes fully stalled on memory reclaim (PSI full). Sustained memory stalls precede ZFS direct-reclaim thrash and OOM evictions; inspect top memory-consuming pods and ARC usage on {{ $labels.node }}.",
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            `max by (node) (rate(node_pressure_memory_stalled_seconds_total{node="${PROD_NODE_HOSTNAME}"}[5m])) > 0.05`,
          ),
          for: "5m",
          labels: { severity: "warning" },
        },
        {
          alert: "ProductionNodeMemoryStallCritical",
          annotations: {
            summary: "Production node memory PSI full stall exceeds 20 percent",
            description: escapePrometheusTemplate(
              "Production node {{ $labels.node }} spent {{ $value | humanizePercentage }} of the last 5 minutes fully stalled on memory reclaim (PSI full). Active thrash risks control-plane stalls or OOM kills; shed memory load on {{ $labels.node }} immediately.",
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            `max by (node) (rate(node_pressure_memory_stalled_seconds_total{node="${PROD_NODE_HOSTNAME}"}[5m])) > 0.2`,
          ),
          for: "2m",
          labels: { severity: "critical" },
        },
        {
          alert: "ProductionNodeCpuPressureHigh",
          annotations: {
            summary: "Production node CPU PSI waiting exceeds 70 percent",
            description: escapePrometheusTemplate(
              "Production node {{ $labels.node }} has tasks waiting for CPU {{ $value | humanizePercentage }} of the time over 5 minutes (PSI some). Sustained runqueue contention degrades control-plane and workload latency; inspect CPU-throttled or runaway pods on {{ $labels.node }}.",
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            `max by (node) (rate(node_pressure_cpu_waiting_seconds_total{node="${PROD_NODE_HOSTNAME}"}[5m])) > 0.7`,
          ),
          for: "10m",
          labels: { severity: "warning" },
        },
        {
          alert: "ProductionNodeCpuPressureCritical",
          annotations: {
            summary: "Production node CPU PSI waiting exceeds 90 percent",
            description: escapePrometheusTemplate(
              "Production node {{ $labels.node }} has tasks waiting for CPU {{ $value | humanizePercentage }} of the time over 5 minutes (PSI some). Severe runqueue saturation can starve kube-apiserver and machined heartbeats; check runaway workloads on {{ $labels.node }} immediately.",
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            `max by (node) (rate(node_pressure_cpu_waiting_seconds_total{node="${PROD_NODE_HOSTNAME}"}[5m])) > 0.9`,
          ),
          for: "5m",
          labels: { severity: "critical" },
        },
        {
          alert: "ProductionNodeIoStallHigh",
          annotations: {
            summary: "Production node I/O PSI full stall exceeds 25 percent",
            description: escapePrometheusTemplate(
              "Production node {{ $labels.node }} spent {{ $value | humanizePercentage }} of the last 5 minutes fully stalled on I/O (PSI full). Inspect ZFS pool saturation, active scrubs/backups, and high-IOPS pods on {{ $labels.node }}.",
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            `max by (node) (rate(node_pressure_io_stalled_seconds_total{node="${PROD_NODE_HOSTNAME}"}[5m])) > 0.25`,
          ),
          for: "10m",
          labels: { severity: "warning" },
        },
      ],
    },
  ];
}
