import * as dashboard from "@grafana/grafana-foundation-sdk/dashboard";
import * as common from "@grafana/grafana-foundation-sdk/common";
import * as stat from "@grafana/grafana-foundation-sdk/stat";
import * as prometheus from "@grafana/grafana-foundation-sdk/prometheus";
import {
  createAbsoluteThresholds,
  createTimeseriesPanel,
  type ThresholdStep,
} from "@shepherdjerred/homelab/cdk8s/grafana/shared/dashboard-panels.ts";

type Datasource = { type: string; uid: string };

export const VELERO_SUCCESS_RATE_THRESHOLDS: ThresholdStep[] = [
  { value: 0, color: "red" },
  { value: 95, color: "yellow" },
  { value: 99, color: "green" },
];

type VeleroStatPanelOptions = {
  title: string;
  description: string;
  expr: string;
  legend: string;
  gridPos: dashboard.GridPos;
  unit?: string;
  graphMode?: common.BigValueGraphMode;
  decimals?: number;
  thresholds?: ThresholdStep[];
};

export function createVeleroStatPanel(
  ds: Datasource,
  options: VeleroStatPanelOptions,
) {
  const panel = new stat.PanelBuilder()
    .title(options.title)
    .description(options.description)
    .datasource(ds)
    .withTarget(
      new prometheus.DataqueryBuilder()
        .expr(options.expr)
        .legendFormat(options.legend),
    )
    .gridPos(options.gridPos);

  if (options.unit != null && options.unit !== "") {
    panel.unit(options.unit);
  }

  if (options.graphMode !== undefined) {
    panel.graphMode(options.graphMode);
  }

  if (options.decimals !== undefined) {
    panel.decimals(options.decimals);
  }

  if (options.thresholds !== undefined) {
    panel.thresholds(createAbsoluteThresholds(options.thresholds));
  }

  return panel;
}

/**
 * Add backup coverage analysis panels
 */
export function addBackupCoveragePanels(
  builder: dashboard.DashboardBuilder,
  ds: Datasource,
  buildNamespaceFilter: () => string,
): void {
  builder.withRow(new dashboard.RowBuilder("PVC Inventory"));

  builder.withPanel(
    createVeleroStatPanel(ds, {
      title: "Largest PVC",
      description: "Largest PVC request by namespace and claim",
      expr: `topk(1, kube_persistentvolumeclaim_resource_requests_storage_bytes{${buildNamespaceFilter()}})`,
      legend: "{{namespace}} / {{persistentvolumeclaim}}",
      gridPos: { x: 0, y: 49, w: 6, h: 4 },
      unit: "bytes",
    }),
  );

  builder.withPanel(
    createVeleroStatPanel(ds, {
      title: "PVC Namespaces",
      description: "Namespaces with at least one PVC",
      expr: `count(count by (namespace) (kube_persistentvolumeclaim_resource_requests_storage_bytes{${buildNamespaceFilter()}}))`,
      legend: "namespaces",
      gridPos: { x: 6, y: 49, w: 6, h: 4 },
      unit: "short",
      graphMode: common.BigValueGraphMode.None,
    }),
  );

  builder.withPanel(
    createVeleroStatPanel(ds, {
      title: "PVC Count",
      description: "PVCs discovered by kube-state-metrics",
      expr: `count(kube_persistentvolumeclaim_resource_requests_storage_bytes{${buildNamespaceFilter()}})`,
      legend: "PVCs",
      gridPos: { x: 12, y: 49, w: 6, h: 4 },
      unit: "short",
      graphMode: common.BigValueGraphMode.None,
    }),
  );

  builder.withPanel(
    createVeleroStatPanel(ds, {
      title: "Total PVC Storage",
      description: "Total requested storage across all PVCs",
      expr: `sum(kube_persistentvolumeclaim_resource_requests_storage_bytes{${buildNamespaceFilter()}})`,
      legend: "storage",
      gridPos: { x: 18, y: 49, w: 6, h: 4 },
      unit: "bytes",
      graphMode: common.BigValueGraphMode.None,
    }),
  );
}

/**
 * Add backup operations panels (deletion success rate, deletion failures)
 */
export function addBackupOperationsPanels(
  builder: dashboard.DashboardBuilder,
  ds: Datasource,
): void {
  builder.withRow(new dashboard.RowBuilder("Backup Operations"));

  // Backup Deletion Success Rate
  builder.withPanel(
    createTimeseriesPanel({
      title: "Backup Deletion Success Rate",
      description:
        "Successful deletion percentage when attempts occurred. No deletions is normal between cleanup operations.",
      noValue: "No deletions",
      datasource: ds,
      targets: [
        {
          query: `(sum(rate(velero_backup_deletion_success_total[5m])) / (sum(rate(velero_backup_deletion_attempt_total[5m])) > 0)) * 100`,
          legend: "Success Rate",
        },
      ],
      unit: "percent",
      decimals: 1,
      thresholds: VELERO_SUCCESS_RATE_THRESHOLDS,
      gridPos: { x: 0, y: 57, w: 12, h: 8 },
    }),
  );

  // Backup Deletion Failures
  builder.withPanel(
    createTimeseriesPanel({
      title: "Backup Deletion Failures",
      description:
        "Rate of backup deletion failures (may cause storage exhaustion)",
      datasource: ds,
      targets: [
        {
          query: `sum(rate(velero_backup_deletion_failure_total[5m]))`,
          legend: "Deletion Failures",
        },
      ],
      unit: "ops",
      thresholds: [
        { value: 0, color: "green" },
        { value: 0.01, color: "yellow" },
        { value: 0.1, color: "red" },
      ],
      gridPos: { x: 12, y: 57, w: 12, h: 8 },
    }),
  );
}
