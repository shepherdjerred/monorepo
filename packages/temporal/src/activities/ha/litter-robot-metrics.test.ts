import { beforeEach, describe, expect, it } from "vitest";
import type { EntityState } from "@shepherdjerred/home-assistant";
import type {
  LitterRobotClient,
  LitterRobotSnapshot,
} from "#lib/ha/litter-robot.ts";
import { register } from "#observability/metrics.ts";
import { resetAllLitterRobotMetrics } from "#observability/metrics-litter-robot.ts";
import { QUEUE_WORKER_DEFINITIONS } from "#worker-config";
import {
  pollLitterRobotMetricsWithClient,
  resetLitterRobotMetricsState,
} from "./litter-robot-metrics.ts";

const T1 = new Date("2026-08-30T08:30:00Z");
const T2 = new Date("2026-08-30T08:32:00Z");

function sampleLines(metricsOutput: string, prefix: string): string[] {
  return metricsOutput
    .split("\n")
    .filter((line) => !line.startsWith("#") && line.startsWith(prefix));
}

function healthySnapshot(
  overrides: Partial<LitterRobotSnapshot> = {},
): LitterRobotSnapshot {
  return {
    name: "Storage",
    online: true,
    ready: true,
    litterPercent: 90.7,
    wastePercent: 33,
    hopperHealth: "ready",
    hopperLabel: "Ready",
    hopperLevelRaw: 1,
    hopperInstalled: true,
    hopperEnabled: true,
    lastSeenAt: "2026-08-30T08:21:53Z",
    diagnosticsFetchedAt: T1.toISOString(),
    entityAvailable: true,
    filterDueAt: "2026-09-26T03:00:32Z",
    totalCycles: 39,
    sourceFresh: true,
    faulted: false,
    ...overrides,
  };
}

function matchingHaStates(): EntityState[] {
  return [
    { entity_id: "sensor.storage_litter_level", state: "90", attributes: {} },
    { entity_id: "sensor.storage_waste_drawer", state: "33", attributes: {} },
    { entity_id: "sensor.storage_status_code", state: "rdy", attributes: {} },
  ];
}

beforeEach(() => {
  resetAllLitterRobotMetrics();
  resetLitterRobotMetricsState();
});

describe("Litter-Robot 5 metrics activity", () => {
  it("emits zero petcare_* sample series before any poll runs (multi-worker safety)", async () => {
    const metrics = await register.metrics();
    expect(sampleLines(metrics, "petcare_")).toEqual([]);
  });

  it("exports bounded petcare_* gauges on a healthy poll without hopper_percent or internal IDs", async () => {
    const client: LitterRobotClient = {
      getStates: async () => matchingHaStates(),
      getLitterRobot: async () => healthySnapshot(),
    };

    const result = await pollLitterRobotMetricsWithClient(client, { now: T1 });
    expect(result).toEqual({
      homeAssistantUp: true,
      whiskerUp: true,
      sourceFresh: true,
      litterHaMismatch: false,
      errors: [],
    });

    const metrics = await register.metrics();
    expect(metrics).toContain(
      'petcare_source_up{source="home_assistant",component="temporal-worker"} 1',
    );
    expect(metrics).toContain(
      'petcare_source_up{source="whisker",component="temporal-worker"} 1',
    );
    expect(metrics).toContain(
      `petcare_whisker_last_success_timestamp_seconds{device="storage",component="temporal-worker"} ${String(T1.getTime() / 1000)}`,
    );
    expect(metrics).toContain(
      'petcare_litter_percent{device="storage",component="temporal-worker"} 90.7',
    );
    expect(metrics).toContain(
      'petcare_litter_waste_percent{device="storage",component="temporal-worker"} 33',
    );
    expect(metrics).toContain(
      'petcare_litter_hopper_status{device="storage",status="ready",component="temporal-worker"} 1',
    );
    expect(metrics).toContain(
      'petcare_litter_hopper_level_raw{device="storage",component="temporal-worker"} 1',
    );
    expect(metrics).toContain(
      'petcare_litter_source_fresh{device="storage",component="temporal-worker"} 1',
    );
    expect(metrics).toContain(
      'petcare_litter_ha_mismatch{device="storage",component="temporal-worker"} 0',
    );
    expect(metrics).not.toContain("hopper_percent");
    expect(metrics).not.toContain("config_entry");
  });

  it("clears stale hopper status labels and nullable optional gauges on subsequent polls", async () => {
    let snapshot = healthySnapshot();
    const client: LitterRobotClient = {
      getStates: async () => matchingHaStates(),
      getLitterRobot: async () => snapshot,
    };

    await pollLitterRobotMetricsWithClient(client, { now: T1 });
    snapshot = healthySnapshot({
      hopperHealth: "jammed",
      hopperLevelRaw: null,
      filterDueAt: null,
      diagnosticsFetchedAt: T2.toISOString(),
    });
    await pollLitterRobotMetricsWithClient(client, { now: T2 });

    const metrics = await register.metrics();
    expect(sampleLines(metrics, "petcare_litter_hopper_status")).toEqual([
      'petcare_litter_hopper_status{device="storage",status="jammed",component="temporal-worker"} 1',
    ]);
    expect(sampleLines(metrics, "petcare_litter_hopper_level_raw")).toEqual([]);
    expect(
      sampleLines(metrics, "petcare_litter_filter_due_timestamp_seconds"),
    ).toEqual([]);
  });

  it("persists lastSuccessfulWhiskerFetchAt and clears robot gauges when Whisker fails", async () => {
    let whiskerShouldFail = false;
    const client: LitterRobotClient = {
      getStates: async () => matchingHaStates(),
      getLitterRobot: async () => {
        if (whiskerShouldFail) {
          throw new Error("Whisker 503");
        }
        return healthySnapshot({ faulted: true });
      },
    };

    await pollLitterRobotMetricsWithClient(client, { now: T1 });
    whiskerShouldFail = true;
    const failed = await pollLitterRobotMetricsWithClient(client, { now: T2 });

    expect(failed.homeAssistantUp).toBe(true);
    expect(failed.whiskerUp).toBe(false);
    expect(failed.sourceFresh).toBeNull();
    expect(failed.litterHaMismatch).toBeNull();
    expect(failed.errors).toEqual(["Whisker diagnostics: Whisker 503"]);

    const metrics = await register.metrics();
    expect(metrics).toContain(
      'petcare_source_up{source="home_assistant",component="temporal-worker"} 1',
    );
    expect(metrics).toContain(
      'petcare_source_up{source="whisker",component="temporal-worker"} 0',
    );
    expect(metrics).toContain(
      `petcare_whisker_last_success_timestamp_seconds{device="storage",component="temporal-worker"} ${String(T1.getTime() / 1000)}`,
    );
    expect(sampleLines(metrics, "petcare_litter_")).toEqual([]);
  });

  it("clears litterHaMismatch while keeping Whisker metrics when Home Assistant states fail", async () => {
    const client: LitterRobotClient = {
      getStates: async () => {
        throw new Error("HA timeout");
      },
      getLitterRobot: async () => healthySnapshot(),
    };

    const result = await pollLitterRobotMetricsWithClient(client, { now: T1 });
    expect(result.homeAssistantUp).toBe(false);
    expect(result.whiskerUp).toBe(true);
    expect(result.litterHaMismatch).toBeNull();

    const metrics = await register.metrics();
    expect(metrics).toContain(
      'petcare_source_up{source="home_assistant",component="temporal-worker"} 0',
    );
    expect(metrics).toContain(
      'petcare_source_up{source="whisker",component="temporal-worker"} 1',
    );
    expect(sampleLines(metrics, "petcare_litter_ha_mismatch")).toEqual([]);
    expect(metrics).toContain(
      'petcare_litter_percent{device="storage",component="temporal-worker"} 90.7',
    );
  });

  it("registers pollLitterRobotMetrics only on the home activity worker", () => {
    const owners = QUEUE_WORKER_DEFINITIONS.filter(
      (definition) =>
        definition.kind === "activity" &&
        Object.hasOwn(definition.activities, "pollLitterRobotMetrics"),
    );
    expect(owners.map((definition) => definition.role)).toEqual(["home"]);
  });
});
