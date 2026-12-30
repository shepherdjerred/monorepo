import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  HA_EXIT_CODES,
  haServicesCommand,
  haStateCommand,
  haStatesCommand,
  haStatusCommand,
  type HaClientLike,
} from "#commands/ha/ha.ts";
import {
  haAutomationsCommand,
  haCallCommand,
  haFireCommand,
} from "#commands/ha/ha-mutations.ts";
import {
  haHistoryCommand,
  haLogbookCommand,
  haTemplateCommand,
} from "#commands/ha/ha-queries.ts";

const StatusOutputSchema = z.object({
  version: z.string(),
  entityCount: z.number(),
  domains: z.record(z.string(), z.number()),
});

const EntityListSchema = z.array(z.object({ entity_id: z.string() }));
const ServiceListSchema = z.array(z.object({ domain: z.string() }));

function makeFakeClient(overrides: Partial<HaClientLike> = {}): HaClientLike {
  return {
    getConfig: vi.fn(async () => ({
      location_name: "Test Home",
      latitude: 0,
      longitude: 0,
      elevation: 0,
      time_zone: "UTC",
      version: "2026.12.0",
      components: ["light", "sensor"],
      unit_system: { temperature: "°F" },
    })),
    getStates: vi.fn(async () => [
      {
        entity_id: "light.desk",
        state: "on",
        attributes: { friendly_name: "Desk Lamp" },
      },
      {
        entity_id: "sensor.temp",
        state: "71",
        attributes: {
          friendly_name: "Office Temperature",
          unit_of_measurement: "°F",
        },
      },
      {
        entity_id: "automation.morning",
        state: "on",
        attributes: { friendly_name: "Morning Routine" },
      },
    ]),
    getState: vi.fn(async (entityId: string) => ({
      entity_id: entityId,
      state: "on",
      attributes: { friendly_name: "Desk Lamp", brightness: 200 },
      last_changed: "2026-12-27T12:00:00Z",
    })),
    getServices: vi.fn(async () => [
      {
        domain: "light",
        services: {
          turn_on: { description: "Turn lights on" },
          turn_off: { description: "Turn lights off" },
        },
      },
      {
        domain: "lock",
        services: {
          lock: { description: "Lock a lock" },
        },
      },
    ]),
    callService: vi.fn(async () => [
      {
        entity_id: "light.desk",
        state: "off",
        attributes: { friendly_name: "Desk Lamp" },
      },
    ]),
    fireEvent: vi.fn(async () => ({ message: "Event test_evt fired." })),
    getHistory: vi.fn(async () => [
      [
        {
          entity_id: "sensor.temp",
          state: "70",
          attributes: {},
          last_changed: "2026-12-27T10:00:00Z",
        },
        {
          entity_id: "sensor.temp",
          state: "71",
          attributes: {},
          last_changed: "2026-12-27T11:00:00Z",
        },
      ],
    ]),
    getLogbook: vi.fn(async () => [
      {
        when: "2026-12-27T11:30:00+00:00",
        entity_id: "light.desk",
        state: "on",
      },
    ]),
    renderTemplate: vi.fn(async () => "above_horizon"),
    ...overrides,
  };
}

describe("toolkit ha commands", () => {
  it("prints JSON status summary with domain counts", async () => {
    const out: string[] = [];
    const client = makeFakeClient();
    const code = await haStatusCommand(
      { json: true, url: "https://ha.example.test" },
      { createClient: async () => client, stdout: (l) => out.push(l) },
    );

    expect(code).toBe(HA_EXIT_CODES.ok);
    const parsed = StatusOutputSchema.parse(JSON.parse(out.join("\n")));
    expect(parsed.version).toBe("2026.12.0");
    expect(parsed.entityCount).toBe(3);
    expect(parsed.domains["light"]).toBe(1);
  });

  it("filters states by domain and search string", async () => {
    const out: string[] = [];
    const client = makeFakeClient();
    const code = await haStatesCommand(
      { domain: "sensor", search: "temp", json: true },
      { createClient: async () => client, stdout: (l) => out.push(l) },
    );

    expect(code).toBe(HA_EXIT_CODES.ok);
    const parsed = EntityListSchema.parse(JSON.parse(out.join("\n")));
    expect(parsed.map((item) => item.entity_id)).toEqual(["sensor.temp"]);
  });

  it("validates entity_id for single state lookup", async () => {
    const err: string[] = [];
    const code = await haStateCommand(
      "invalid",
      {},
      { stderr: (l) => err.push(l) },
    );
    expect(code).toBe(HA_EXIT_CODES.error);
    expect(err.join("\n")).toContain("domain.entity");
  });

  it("supports --dry-run on call without contacting Home Assistant", async () => {
    const out: string[] = [];
    const createClient = vi.fn(async () => makeFakeClient());
    const code = await haCallCommand(
      "light.turn_on",
      {
        entities: ["light.desk"],
        dataJson: '{"brightness_pct":50}',
        dryRun: true,
        json: true,
      },
      { createClient, stdout: (l) => out.push(l) },
    );

    expect(code).toBe(HA_EXIT_CODES.ok);
    expect(createClient).not.toHaveBeenCalled();
    expect(JSON.parse(out.join("\n"))).toEqual({
      dryRun: true,
      domain: "light",
      service: "turn_on",
      data: { brightness_pct: 50, entity_id: "light.desk" },
      returnResponse: false,
    });
  });

  it("calls a service and merges --entity into payload", async () => {
    const out: string[] = [];
    const client = makeFakeClient();
    const code = await haCallCommand(
      "light.turn_off",
      { entities: ["light.desk"] },
      { createClient: async () => client, stdout: (l) => out.push(l) },
    );

    expect(code).toBe(HA_EXIT_CODES.ok);
    expect(client.callService).toHaveBeenCalledWith(
      "light",
      "turn_off",
      { entity_id: "light.desk" },
      {},
    );
    expect(out.join("\n")).toContain("Called light.turn_off");
  });

  it("filters services by domain", async () => {
    const out: string[] = [];
    const client = makeFakeClient();
    const code = await haServicesCommand(
      { domain: "lock", json: true },
      { createClient: async () => client, stdout: (l) => out.push(l) },
    );
    expect(code).toBe(HA_EXIT_CODES.ok);
    const parsed = ServiceListSchema.parse(JSON.parse(out.join("\n")));
    expect(parsed.map((item) => item.domain)).toEqual(["lock"]);
  });

  it("fires events, fetches history/logbook, renders templates, and manages automations", async () => {
    const out: string[] = [];
    const client = makeFakeClient();
    const deps = {
      createClient: async () => client,
      stdout: (l: string) => out.push(l),
      now: () => new Date("2026-12-27T12:00:00.000Z"),
    };

    expect(await haFireCommand("test_evt", { dataJson: '{"a":1}' }, deps)).toBe(
      HA_EXIT_CODES.ok,
    );
    expect(await haHistoryCommand("sensor.temp", { hours: 4 }, deps)).toBe(
      HA_EXIT_CODES.ok,
    );
    expect(await haLogbookCommand({ hours: 2 }, deps)).toBe(HA_EXIT_CODES.ok);
    expect(await haTemplateCommand("{{ states('sun.sun') }}", {}, deps)).toBe(
      HA_EXIT_CODES.ok,
    );
    expect(await haAutomationsCommand("list", undefined, {}, deps)).toBe(
      HA_EXIT_CODES.ok,
    );
    expect(
      await haAutomationsCommand(
        "disable",
        "automation.morning",
        { dryRun: true },
        deps,
      ),
    ).toBe(HA_EXIT_CODES.ok);
    expect(out.join("\n")).toContain("above_horizon");
    expect(out.join("\n")).toContain("/api/services/automation/turn_off");
  });
});
