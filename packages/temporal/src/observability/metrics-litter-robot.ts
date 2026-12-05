import { Gauge } from "prom-client";
import type { LitterRobotSnapshot } from "#lib/ha/litter-robot.ts";
import { register } from "./metrics.ts";

// Every Gauge below declares bounded `labelNames` so unrelated Temporal worker
// roles (which import `activities/index.ts` and never run the LR5 poll
// activity) emit zero `petcare_*` time series instead of default-0 series.
// Never expose internal config entry IDs or raw diagnostics as metric labels.
export const LITTER_ROBOT_DEVICE_LABEL = "storage";

const deviceLabelNames = ["device"] as const;

export const petcareSourceUp = new Gauge({
  name: "petcare_source_up",
  help: "Whether a pet-care source was read successfully.",
  labelNames: ["source"] as const,
  registers: [register],
});

export const petcareWhiskerLastSuccessTimestampSeconds = new Gauge({
  name: "petcare_whisker_last_success_timestamp_seconds",
  help: "Last validated Whisker diagnostics fetch; device lastSeen is not a heartbeat.",
  labelNames: deviceLabelNames,
  registers: [register],
});

export const petcareLitterPercent = new Gauge({
  name: "petcare_litter_percent",
  help: "Fresh LR5 globe litter percentage.",
  labelNames: deviceLabelNames,
  registers: [register],
});

export const petcareLitterWastePercent = new Gauge({
  name: "petcare_litter_waste_percent",
  help: "Fresh LR5 waste drawer percentage.",
  labelNames: deviceLabelNames,
  registers: [register],
});

export const petcareLitterHopperStatus = new Gauge({
  name: "petcare_litter_hopper_status",
  help: "Fresh LR5 hopper categorical state.",
  labelNames: ["device", "status"] as const,
  registers: [register],
});

export const petcareLitterOnline = new Gauge({
  name: "petcare_litter_online",
  help: "Whether the LR5 reports itself online (1) or offline (0).",
  labelNames: deviceLabelNames,
  registers: [register],
});

export const petcareLitterReady = new Gauge({
  name: "petcare_litter_ready",
  help: "Whether the LR5 status indicator is READY (1) or not (0).",
  labelNames: deviceLabelNames,
  registers: [register],
});

export const petcareLitterSourceFresh = new Gauge({
  name: "petcare_litter_source_fresh",
  help: "Whether the last validated LR5 fetch had an available associated Home Assistant entity (1) or not (0).",
  labelNames: deviceLabelNames,
  registers: [register],
});

export const petcareLitterEntityAvailable = new Gauge({
  name: "petcare_litter_entity_available",
  help: "Whether the associated Home Assistant litterrobot vacuum entity is available (1) or not (0).",
  labelNames: deviceLabelNames,
  registers: [register],
});

export const petcareLitterLastSeenTimestampSeconds = new Gauge({
  name: "petcare_litter_last_seen_timestamp_seconds",
  help: "Whisker device-change timestamp; informational, not a source heartbeat.",
  labelNames: deviceLabelNames,
  registers: [register],
});

export const petcareLitterFault = new Gauge({
  name: "petcare_litter_fault",
  help: "Whether the LR5 reports a hardware fault or unrecognized fault status (1) or not (0).",
  labelNames: deviceLabelNames,
  registers: [register],
});

export const petcareLitterHopperInstalled = new Gauge({
  name: "petcare_litter_hopper_installed",
  help: "Whether the LR5 LitterHopper is installed (1) or not (0).",
  labelNames: deviceLabelNames,
  registers: [register],
});

export const petcareLitterHopperEnabled = new Gauge({
  name: "petcare_litter_hopper_enabled",
  help: "Whether the LR5 LitterHopper is enabled (1) or not (0).",
  labelNames: deviceLabelNames,
  registers: [register],
});

export const petcareLitterHopperLevelRaw = new Gauge({
  name: "petcare_litter_hopper_level_raw",
  help: "Raw Whisker hopper-level indicator; its scale is not established.",
  labelNames: deviceLabelNames,
  registers: [register],
});

export const petcareLitterFilterDueTimestampSeconds = new Gauge({
  name: "petcare_litter_filter_due_timestamp_seconds",
  help: "LR5 filter replacement due time as a Unix timestamp.",
  labelNames: deviceLabelNames,
  registers: [register],
});

export const petcareLitterHaMismatch = new Gauge({
  name: "petcare_litter_ha_mismatch",
  help: "Whether ordinary HA LR5 entities disagree with fresh Whisker diagnostics.",
  labelNames: deviceLabelNames,
  registers: [register],
});

export type LitterRobotMetricsObservation = {
  sourceUp: {
    homeAssistant: boolean;
    whisker: boolean;
  };
  litterRobot: LitterRobotSnapshot | null;
  litterHaMismatch: boolean | null;
};

const ROBOT_GAUGES = [
  petcareLitterPercent,
  petcareLitterWastePercent,
  petcareLitterHopperStatus,
  petcareLitterOnline,
  petcareLitterReady,
  petcareLitterSourceFresh,
  petcareLitterEntityAvailable,
  petcareLitterLastSeenTimestampSeconds,
  petcareLitterFault,
  petcareLitterHopperInstalled,
  petcareLitterHopperEnabled,
  petcareLitterHopperLevelRaw,
  petcareLitterFilterDueTimestampSeconds,
] as const;

export function resetAllLitterRobotMetrics(): void {
  petcareSourceUp.reset();
  petcareWhiskerLastSuccessTimestampSeconds.reset();
  petcareLitterHaMismatch.reset();
  for (const gauge of ROBOT_GAUGES) {
    gauge.reset();
  }
}

function boolMetric(value: boolean): number {
  return value ? 1 : 0;
}

function setOptionalDeviceGauge(
  gauge: Gauge<"device">,
  value: number | null | undefined,
): void {
  if (value == null) {
    gauge.reset();
    return;
  }
  gauge.set({ device: LITTER_ROBOT_DEVICE_LABEL }, value);
}

function recordRobotGauges(robot: LitterRobotSnapshot | null): void {
  if (robot === null) {
    for (const gauge of ROBOT_GAUGES) {
      gauge.reset();
    }
    return;
  }

  const device = { device: LITTER_ROBOT_DEVICE_LABEL };
  petcareLitterPercent.set(device, robot.litterPercent);
  petcareLitterWastePercent.set(device, robot.wastePercent);
  petcareLitterHopperStatus.reset();
  petcareLitterHopperStatus.set(
    { device: LITTER_ROBOT_DEVICE_LABEL, status: robot.hopperHealth },
    1,
  );
  petcareLitterOnline.set(device, boolMetric(robot.online));
  petcareLitterReady.set(device, boolMetric(robot.ready));
  petcareLitterSourceFresh.set(device, boolMetric(robot.sourceFresh));
  petcareLitterEntityAvailable.set(device, boolMetric(robot.entityAvailable));
  petcareLitterLastSeenTimestampSeconds.set(
    device,
    new Date(robot.lastSeenAt).getTime() / 1000,
  );
  petcareLitterFault.set(device, boolMetric(robot.faulted));
  petcareLitterHopperInstalled.set(device, boolMetric(robot.hopperInstalled));
  petcareLitterHopperEnabled.set(device, boolMetric(robot.hopperEnabled));
  setOptionalDeviceGauge(petcareLitterHopperLevelRaw, robot.hopperLevelRaw);
  setOptionalDeviceGauge(
    petcareLitterFilterDueTimestampSeconds,
    robot.filterDueAt === null
      ? null
      : new Date(robot.filterDueAt).getTime() / 1000,
  );
}

/**
 * Update all `petcare_*` gauges synchronously from one poll observation.
 *
 * When Whisker diagnostics fail (`litterRobot === null`), every robot gauge
 * (including `petcare_litter_source_fresh`) is cleared so stale fault/level
 * readings cannot linger, while `petcare_whisker_last_success_timestamp_seconds`
 * keeps the last validated fetch timestamp.
 */
export function recordLitterRobotMetrics(
  observation: LitterRobotMetricsObservation,
  lastSuccessfulWhiskerFetchAt: string | undefined = observation.litterRobot
    ?.diagnosticsFetchedAt,
): void {
  petcareSourceUp.set(
    { source: "home_assistant" },
    boolMetric(observation.sourceUp.homeAssistant),
  );
  petcareSourceUp.set(
    { source: "whisker" },
    boolMetric(observation.sourceUp.whisker),
  );

  setOptionalDeviceGauge(
    petcareWhiskerLastSuccessTimestampSeconds,
    lastSuccessfulWhiskerFetchAt === undefined
      ? undefined
      : new Date(lastSuccessfulWhiskerFetchAt).getTime() / 1000,
  );

  recordRobotGauges(observation.litterRobot);

  setOptionalDeviceGauge(
    petcareLitterHaMismatch,
    observation.litterHaMismatch === null
      ? null
      : boolMetric(observation.litterHaMismatch),
  );
}
