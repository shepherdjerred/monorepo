import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HomeAssistantEventClient,
  type EntityState,
} from "@shepherdjerred/home-assistant";
import {
  LitterRobotHomeAssistantClient,
  litterValuesMismatch,
  parseLitterRobotDiagnostics,
  WhiskerDiagnosticsSchema,
} from "./litter-robot.ts";

const NOW = new Date("2026-08-30T08:30:00Z");

afterEach(() => {
  vi.restoreAllMocks();
});

function readyRobot() {
  return {
    type: "LR5_PRO",
    name: "Storage",
    updatedAt: "2026-08-30T08:22:06Z",
    nextFilterReplacementDate: "2026-09-26T03:00:32Z",
    hopperSettings: { mode: "Enabled" },
    state: {
      isOnline: true,
      lastSeen: "2026-08-30T08:21:53Z",
      statusIndicator: { title: "Ready", type: "READY" },
      dfiLevelPercent: 33,
      litterLevelPercent: 90.7,
      hopperLitterLevel: 1,
      hopperFault: "HopperFaultClear",
      hopperStatusIndicator: { title: "Ready", value: "READY" },
      isHopperInstalled: true,
      hopperStateLastUpdated: "2026-08-30T08:22:06Z",
      isLaserDirty: false,
      isBonnetRemoved: false,
      isDrawerRemoved: false,
      isDrawerFull: false,
      globeMotorFaultStatus: "MtrFaultClear",
      globeMotorRetractFaultStatus: "MtrFaultClear",
      pinchStatus: "Clear",
      isUsbFaultDetected: false,
      isGasSensorFaultDetected: false,
      displayCode: "DcModeIdle",
      odometerCleanCycles: 39,
    },
  };
}

function parseRobot(robot: unknown, entityAvailable = true) {
  return parseLitterRobotDiagnostics(
    WhiskerDiagnosticsSchema.parse({ robots: [robot], pets: [] }),
    NOW,
    entityAvailable,
  );
}

function matchingHaStates(): EntityState[] {
  return [
    {
      entity_id: "sensor.storage_litter_level",
      state: "90",
      attributes: {},
    },
    {
      entity_id: "sensor.storage_waste_drawer",
      state: "33",
      attributes: {},
    },
    {
      entity_id: "sensor.storage_status_code",
      state: "rdy",
      attributes: {},
    },
  ];
}

describe("LR5 Pro diagnostics parsing", () => {
  it("does not classify DRAWER_ALMOST_FULL as a robot fault", () => {
    const base = readyRobot();
    const robot = parseRobot({
      ...base,
      state: {
        ...base.state,
        dfiLevelPercent: 73,
        statusIndicator: {
          title: "Drawer almost full",
          type: "DRAWER_ALMOST_FULL",
        },
      },
    });
    expect(robot).toMatchObject({
      ready: false,
      faulted: false,
      wastePercent: 73,
    });
  });

  it.each([
    "isLaserDirty",
    "isBonnetRemoved",
    "isDrawerRemoved",
    "isDrawerFull",
    "isUsbFaultDetected",
    "isGasSensorFaultDetected",
  ] as const)("an almost-full advisory does not hide %s", (fault) => {
    const base = readyRobot();
    const robot = parseRobot({
      ...base,
      state: {
        ...base.state,
        [fault]: true,
        statusIndicator: {
          title: "Drawer almost full",
          type: "DRAWER_ALMOST_FULL",
        },
      },
    });
    expect(robot.faulted).toBe(true);
  });

  it.each([
    "globeMotorFaultStatus",
    "globeMotorRetractFaultStatus",
    "pinchStatus",
  ] as const)("reports explicit %s fault during normal cycling", (field) => {
    const base = readyRobot();
    const robot = parseRobot({
      ...base,
      state: {
        ...base.state,
        statusIndicator: { title: "Cycling", type: "CYCLING" },
        [field]: "Fault",
      },
    });
    expect(robot.faulted).toBe(true);
  });

  it.each([
    "CYCLING",
    "CLEAN_CYCLE_COMPLETE",
    "CAT_DETECTED",
    "CAT_SENSOR_TIMING",
    "CAT_SENSOR_INTERRUPTED",
    "EMPTY_CYCLE",
    "PAUSED",
    "POWER_UP",
    "POWER_DOWN",
    "LITTER_LOW",
    "DRAWER_ALMOST_FULL",
    "clean_cycle_complete",
  ])("does not classify normal %s activity as a robot fault", (type) => {
    const base = readyRobot();
    const parsed = parseRobot({
      ...base,
      state: { ...base.state, statusIndicator: { title: type, type } },
    });
    expect(parsed.faulted).toBe(false);
    expect(parsed.ready).toBe(false);
  });

  it("keeps an unknown robot status actionable", () => {
    const base = readyRobot();
    expect(
      parseRobot({
        ...base,
        state: {
          ...base.state,
          statusIndicator: {
            title: "New provider status",
            type: "UNRECOGNIZED_STATUS",
          },
        },
      }).faulted,
    ).toBe(true);
  });

  it("fails closed on malformed LR5 payloads", () => {
    expect(() => parseRobot({ type: "LR5_PRO", name: "Storage" })).toThrow(
      "Expected one valid LR5 Pro diagnostics record",
    );
  });

  it("keeps old device-change timestamps informational and ties sourceFresh to entityAvailable", () => {
    const base = readyRobot();
    const fresh = parseRobot(
      { ...base, state: { ...base.state, lastSeen: "2026-08-30T07:00:00Z" } },
      true,
    );
    expect(fresh.sourceFresh).toBe(true);
    expect(fresh.diagnosticsFetchedAt).toBe(NOW.toISOString());
    expect(fresh.lastSeenAt).toBe("2026-08-30T07:00:00Z");

    const stale = parseRobot(base, false);
    expect(stale.sourceFresh).toBe(false);
    expect(stale.entityAvailable).toBe(false);
  });
});

describe("LR5 Pro hopper classification", () => {
  it.each([null, "HopperFaultClear"])(
    "parses Ready hopper with fault field %s without false fault",
    (hopperFault) => {
      const base = readyRobot();
      const robot = parseRobot({
        ...base,
        state: { ...base.state, hopperFault },
      });
      expect(robot).toMatchObject({
        ready: true,
        sourceFresh: true,
        hopperHealth: "ready",
        hopperLevelRaw: 1,
        faulted: false,
      });
    },
  );

  it.each(["MOTOR_FAULT_SHORT", "MOTOR_OT_AMPS", "MOTOR_DISCONNECTED"])(
    "classifies motor fault indicator %s as motor-fault",
    (value) => {
      const base = readyRobot();
      const robot = parseRobot({
        ...base,
        state: {
          ...base.state,
          hopperStatusIndicator: { value, title: value },
        },
      });
      expect(robot.hopperHealth).toBe("motor-fault");
    },
  );

  it.each(["HopperFaultUnrecognized", "HopperFaultClearUnknown"])(
    "treats unsupported fault value %s as fault",
    (hopperFault) => {
      const base = readyRobot();
      const robot = parseRobot({
        ...base,
        state: { ...base.state, hopperFault },
      });
      expect(robot.hopperHealth).toBe("fault");
    },
  );

  it.each([
    ["LOW", "Low", "low"],
    ["EMPTY", "Empty", "empty"],
    ["DISCONNECTED", "Disconnected", "disconnected"],
    ["JAMMED", "Jammed", "jammed"],
  ])("classifies hopper %s as %s", (value, title, expected) => {
    const base = readyRobot();
    const robot = parseRobot({
      ...base,
      state: {
        ...base.state,
        hopperStatusIndicator: { value, title },
      },
    });
    expect(robot.hopperHealth).toBe(expected);
  });

  it("keeps unavailable hopper payloads explicit as unknown", () => {
    const base = readyRobot();
    const robot = parseRobot({
      ...base,
      state: {
        ...base.state,
        hopperLitterLevel: null,
        hopperStatusIndicator: null,
      },
    });
    expect(robot.hopperHealth).toBe("unknown");
    expect(robot.hopperLevelRaw).toBeNull();
  });
});

describe("HA vs Whisker mismatch detection", () => {
  it("returns false when HA states agree within 1% and status matches", () => {
    const robot = parseRobot(readyRobot());
    expect(litterValuesMismatch(matchingHaStates(), robot)).toBe(false);
  });

  it("ignores non-sensor entities sharing the _waste_drawer suffix (e.g. button.storage_reset_waste_drawer)", () => {
    const robot = parseRobot(readyRobot());
    const statesWithResetButton = [
      {
        entity_id: "button.storage_reset_waste_drawer",
        state: "unknown",
        attributes: {},
      },
      ...matchingHaStates(),
    ];
    expect(litterValuesMismatch(statesWithResetButton, robot)).toBe(false);
  });

  it("returns true when any required HA entity is missing", () => {
    const robot = parseRobot(readyRobot());
    expect(litterValuesMismatch(matchingHaStates().slice(0, 2), robot)).toBe(
      true,
    );
  });

  it("returns true when HA litter or waste levels diverge by more than 1%", () => {
    const robot = parseRobot(readyRobot());
    const drifted = matchingHaStates().map((entity) =>
      entity.entity_id === "sensor.storage_waste_drawer"
        ? { ...entity, state: "50" }
        : entity,
    );
    expect(litterValuesMismatch(drifted, robot)).toBe(true);
  });

  it("returns true when HA numeric entities are unavailable", () => {
    const robot = parseRobot(readyRobot());
    const unavailable = matchingHaStates().map((entity) =>
      entity.entity_id === "sensor.storage_litter_level"
        ? { ...entity, state: "unavailable" }
        : entity,
    );
    expect(litterValuesMismatch(unavailable, robot)).toBe(true);
  });

  it("returns true when robot is ready in Whisker but HA status_code is not ready", () => {
    const robot = parseRobot(readyRobot());
    const staleStatus = matchingHaStates().map((entity) =>
      entity.entity_id === "sensor.storage_status_code"
        ? { ...entity, state: "df1" }
        : entity,
    );
    expect(litterValuesMismatch(staleStatus, robot)).toBe(true);
  });
});

describe("LitterRobotHomeAssistantClient discovery", () => {
  it("discovers the config entry via entity registry, caches it, and rediscovers after failure", async () => {
    vi.spyOn(HomeAssistantEventClient.prototype, "connect").mockResolvedValue();
    vi.spyOn(HomeAssistantEventClient.prototype, "close").mockResolvedValue();
    const registry = vi
      .spyOn(HomeAssistantEventClient.prototype, "getEntityRegistry")
      .mockResolvedValue([
        {
          entity_id: "vacuum.renamed_lr5",
          unique_id: "robot",
          platform: "litterrobot",
          config_entry_id: "config-entry-secret-id",
          device_id: null,
          area_id: null,
          name: null,
          original_name: null,
          disabled_by: null,
        },
      ]);

    let currentState = "docked";
    let failDiagnostics = false;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (url.endsWith("/api/states/vacuum.renamed_lr5")) {
        return Response.json({
          entity_id: "vacuum.renamed_lr5",
          state: currentState,
          attributes: {},
        });
      }
      if (
        url.endsWith("/api/diagnostics/config_entry/config-entry-secret-id")
      ) {
        if (failDiagnostics) {
          return new Response("upstream error", { status: 502 });
        }
        return Response.json({
          home_assistant: {},
          custom_components: {},
          integration_manifest: {},
          setup_times: {},
          issues: [],
          data: { robots: [readyRobot()], pets: [] },
        });
      }
      throw new Error(`Unexpected request ${url}`);
    });

    const client = new LitterRobotHomeAssistantClient("http://ha.local", "tok");
    const first = await client.getLitterRobot(NOW);
    expect(first.sourceFresh).toBe(true);

    currentState = "unavailable";
    const second = await client.getLitterRobot(NOW);
    expect(second.sourceFresh).toBe(false);
    expect(registry).toHaveBeenCalledTimes(1);

    failDiagnostics = true;
    await expect(client.getLitterRobot(NOW)).rejects.toThrow();

    failDiagnostics = false;
    currentState = "docked";
    const recovered = await client.getLitterRobot(NOW);
    expect(recovered.sourceFresh).toBe(true);
    expect(registry).toHaveBeenCalledTimes(2);
  });
});
