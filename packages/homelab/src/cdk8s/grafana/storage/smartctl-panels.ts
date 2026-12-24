import * as dashboard from "@grafana/grafana-foundation-sdk/dashboard";
import { createTimeseriesPanel } from "@shepherdjerred/homelab/cdk8s/grafana/shared/dashboard-panels.ts";

type Datasource = { type: string; uid: string };

// `bySerial` joins smartmon_device_info via group_left so panels group/label by
// the stable serial_number instead of the unstable /dev path. See smartctl-dashboard.ts.
type BySerial = (metric: string) => string;

// Legend that names the physical drive rather than its (unstable) /dev path.
export const DRIVE_LEGEND = "{{device_model}} {{serial_number}}";

/**
 * Add error tracking panels (UDMA CRC errors, raw read error rate)
 */
export function addErrorTrackingPanels(
  builder: dashboard.DashboardBuilder,
  ds: Datasource,
  bySerial: BySerial,
): void {
  builder.withRow(new dashboard.RowBuilder("Error Tracking"));

  // UDMA CRC Errors
  builder.withPanel(
    createTimeseriesPanel({
      title: "UDMA CRC Errors",
      description: "UDMA CRC error count (indicates cable/interface issues)",
      datasource: ds,
      targets: [
        {
          query: `(${bySerial("smartmon_udma_crc_error_count_raw_value")}) or on() vector(0)`,
          legend: DRIVE_LEGEND,
        },
      ],
      unit: "short",
      thresholds: [
        { value: 0, color: "green" },
        { value: 1, color: "yellow" },
      ],
      gridPos: { x: 0, y: 21, w: 12, h: 8 },
    }),
  );

  // Raw Read Error Rate
  builder.withPanel(
    createTimeseriesPanel({
      title: "Raw Read Error Rate",
      description: "Raw read error rate per device",
      datasource: ds,
      targets: [
        {
          query: `(${bySerial("smartmon_raw_read_error_rate_raw_value")}) or on() vector(0)`,
          legend: DRIVE_LEGEND,
        },
      ],
      unit: "short",
      gridPos: { x: 12, y: 21, w: 12, h: 8 },
    }),
  );
}

/**
 * Add device lifecycle panels (power on hours, power cycle count)
 */
export function addLifecyclePanels(
  builder: dashboard.DashboardBuilder,
  ds: Datasource,
  bySerial: BySerial,
): void {
  builder.withRow(new dashboard.RowBuilder("Device Lifecycle"));

  // Power On Hours
  builder.withPanel(
    createTimeseriesPanel({
      title: "Power On Hours",
      description: "Total power-on hours per device",
      datasource: ds,
      targets: [
        {
          query: bySerial("smartmon_power_on_hours_raw_value"),
          legend: DRIVE_LEGEND,
        },
      ],
      unit: "h",
      gridPos: { x: 0, y: 29, w: 12, h: 8 },
    }),
  );

  // Power Cycle Count
  builder.withPanel(
    createTimeseriesPanel({
      title: "Power Cycle Count",
      description: "Number of power cycles per device",
      datasource: ds,
      targets: [
        {
          query: bySerial("smartmon_power_cycle_count_raw_value"),
          legend: DRIVE_LEGEND,
        },
      ],
      unit: "short",
      thresholds: [
        { value: 0, color: "green" },
        { value: 10_000, color: "yellow" },
      ],
      gridPos: { x: 12, y: 29, w: 12, h: 8 },
    }),
  );
}

/**
 * Add sector health panels (reallocated, pending, uncorrectable)
 */
export function addSectorHealthPanels(
  builder: dashboard.DashboardBuilder,
  ds: Datasource,
  bySerial: BySerial,
): void {
  builder.withRow(new dashboard.RowBuilder("Sector Health"));

  // Reallocated Sectors
  builder.withPanel(
    createTimeseriesPanel({
      title: "Reallocated Sectors",
      description: "Number of reallocated sectors per device",
      datasource: ds,
      targets: [
        {
          query: bySerial("smartmon_reallocated_sector_ct_raw_value"),
          legend: DRIVE_LEGEND,
        },
      ],
      unit: "short",
      thresholds: [
        { value: 0, color: "green" },
        { value: 1, color: "yellow" },
        { value: 10, color: "red" },
      ],
      gridPos: { x: 0, y: 13, w: 8, h: 8 },
    }),
  );

  // Pending Sectors
  builder.withPanel(
    createTimeseriesPanel({
      title: "Pending Sectors",
      description: "Number of pending sectors waiting for reallocation",
      datasource: ds,
      targets: [
        {
          query: `(${bySerial("smartmon_current_pending_sector_raw_value")}) or on() vector(0)`,
          legend: DRIVE_LEGEND,
        },
      ],
      unit: "short",
      thresholds: [
        { value: 0, color: "green" },
        { value: 1, color: "yellow" },
        { value: 5, color: "red" },
      ],
      gridPos: { x: 8, y: 13, w: 8, h: 8 },
    }),
  );

  // Uncorrectable Errors
  builder.withPanel(
    createTimeseriesPanel({
      title: "Uncorrectable Errors",
      description: "Number of uncorrectable errors per device",
      datasource: ds,
      targets: [
        {
          query: `${bySerial("smartmon_offline_uncorrectable_raw_value")} or ${bySerial("smartmon_reported_uncorrect_raw_value")}`,
          legend: DRIVE_LEGEND,
        },
      ],
      unit: "short",
      thresholds: [
        { value: 0, color: "green" },
        { value: 1, color: "red" },
      ],
      gridPos: { x: 16, y: 13, w: 8, h: 8 },
    }),
  );
}
