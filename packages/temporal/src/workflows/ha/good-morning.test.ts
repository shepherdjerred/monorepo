import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { EntityState } from "@shepherdjerred/home-assistant";
import {
  ActivityFailure,
  ApplicationFailure,
  RetryState,
} from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import type { OutcomeRecord } from "#activities/outcome.ts";
import {
  HA_ENTITY_NOT_FOUND_ERROR_TYPE,
  HA_OPTIONAL_MEDIA_PLAYER_ERROR_TYPE,
  OUTDOOR_WEATHER_UNAVAILABLE_ERROR_TYPE,
} from "#shared/infra/ha-errors.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import {
  floorPreheatHoldChunks,
  FLOOR_PREHEAT_CHUNKS,
  FLOOR_PREHEAT_LEGACY_CHUNKS,
  goodMorningGetUp,
  goodMorningPreheat,
  goodMorningWakeUp,
  shouldHeatFloor,
} from "./good-morning.ts";
import { HA_READ_RETRY } from "./util.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

const TASK_QUEUE = TASK_QUEUES.HOME;
// Each integration case compiles and starts a native Temporal worker. The
// default 5s Bun timeout is too short when the full repository test graph is
// sharing the CI host, even though workflow time itself is skipped.
const WORKFLOW_TEST_TIMEOUT_MS = 30_000;
// Sentinel for "Home Assistant does not have this entity at all", which the
// activity surfaces as a typed failure rather than any state string.
const MISSING_ENTITY = "__missing__";
const DEFAULT_ZONE_ATTRIBUTES: Record<string, unknown> = {
  latitude: 47.6,
  longitude: -122.3,
};

let testEnv: TestWorkflowEnvironment;

beforeAll(async () => {
  testEnv = await TestWorkflowEnvironment.createTimeSkipping();
}, 60_000);

afterAll(async () => {
  await testEnv.teardown();
});

type ServiceCall = {
  domain: string;
  service: string;
  data: Record<string, unknown>;
};

type Scenario = {
  indoorC: number;
  indoorState: string;
  outdoorC: number;
  zoneAttributes: Record<string, unknown>;
  temperatureReadAttempts: number;
  serviceCalls: ServiceCall[];
  notifications: string[];
  outcomes: OutcomeRecord[];
  mediaPlayerFailures: Set<string>;
  weatherFailure: ApplicationFailure | undefined;
  weatherAttempts: number;
};

function makeScenario(
  temps: { indoorC: number; outdoorC: number },
  zoneAttributes: Record<string, unknown> = DEFAULT_ZONE_ATTRIBUTES,
): Scenario {
  return {
    indoorC: temps.indoorC,
    indoorState: String(temps.indoorC),
    outdoorC: temps.outdoorC,
    zoneAttributes,
    temperatureReadAttempts: 0,
    serviceCalls: [],
    notifications: [],
    outcomes: [],
    mediaPlayerFailures: new Set(),
    weatherFailure: undefined,
    weatherAttempts: 0,
  };
}

function entityState(
  entityId: string,
  state: string,
  attributes: Record<string, unknown> = {},
): EntityState {
  return { entity_id: entityId, state, attributes };
}

function makeActivities(scenario: Scenario) {
  const callMediaPlayerService = (
    service: string,
    data: Record<string, unknown>,
  ): Promise<void> => {
    scenario.serviceCalls.push({
      domain: "media_player",
      service,
      data,
    });
    const entityId = data["entity_id"];
    return typeof entityId === "string" &&
      scenario.mediaPlayerFailures.has(`${service}:${entityId}`)
      ? Promise.reject(
          ApplicationFailure.retryable(
            `Home Assistant media_player.${service} unavailable for ${entityId}`,
            HA_OPTIONAL_MEDIA_PLAYER_ERROR_TYPE,
          ),
        )
      : Promise.resolve();
  };

  return {
    getEntityState: (entityId: string): Promise<EntityState> => {
      switch (entityId) {
        case "person.jerred":
          return Promise.resolve(entityState(entityId, "home"));
        case "person.shuxin":
          return Promise.resolve(entityState(entityId, "not_home"));
        case "sensor.master_bathroom_temperature":
          if (scenario.indoorState === MISSING_ENTITY) {
            scenario.temperatureReadAttempts += 1;
            // Retryable, exactly as the real activity raises it, so the
            // degraded path is exercised only after the retry budget runs out.
            return Promise.reject(
              ApplicationFailure.retryable(
                `Home Assistant has no entity ${entityId}`,
                HA_ENTITY_NOT_FOUND_ERROR_TYPE,
              ),
            );
          }
          return Promise.resolve(
            entityState(entityId, scenario.indoorState, {
              unit_of_measurement: "°C",
            }),
          );
        case "zone.home":
          return Promise.resolve(
            entityState(entityId, "zoning", scenario.zoneAttributes),
          );
        default:
          throw new Error(`Unexpected entity read: ${entityId}`);
      }
    },
    callService: (
      domain: string,
      service: string,
      data: Record<string, unknown>,
    ): Promise<void> => {
      if (domain === "media_player") {
        return callMediaPlayerService(service, data);
      }
      scenario.serviceCalls.push({ domain, service, data });
      return Promise.resolve();
    },
    callOptionalMediaPlayerService: callMediaPlayerService,
    sendNotification: (title: string): Promise<void> => {
      scenario.notifications.push(title);
      return Promise.resolve();
    },
    recordWorkflowOutcome: (record: OutcomeRecord): Promise<void> => {
      scenario.outcomes.push(record);
      return Promise.resolve();
    },
    getOutdoorTemperatureC: (): Promise<number> => {
      scenario.weatherAttempts += 1;
      return scenario.weatherFailure === undefined
        ? Promise.resolve(scenario.outdoorC)
        : Promise.reject(scenario.weatherFailure);
    },
  };
}

function weatherOutage(): ApplicationFailure {
  return ApplicationFailure.retryable(
    "Open-Meteo request failed: timed out",
    OUTDOOR_WEATHER_UNAVAILABLE_ERROR_TYPE,
  );
}

const TURN_OFF_MASTER_BATHROOM: ServiceCall = {
  domain: "climate",
  service: "turn_off",
  data: { entity_id: "climate.master_bathroom" },
};

function climateCalls(scenario: Scenario): ServiceCall[] {
  return scenario.serviceCalls.filter((call) => call.domain === "climate");
}

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null && key in value
    ? (Reflect.get(value, key) as unknown)
    : undefined;
}

function durationSeconds(value: unknown): number {
  return typeof value === "number" ||
    typeof value === "bigint" ||
    typeof value === "string" ||
    (typeof value === "object" && value !== null)
    ? Number(value)
    : Number.NaN;
}

function quarterHourTimers(history: unknown): number {
  const events = field(history, "events");
  if (!Array.isArray(events)) return 0;
  return events.filter((event: unknown) => {
    const seconds = durationSeconds(
      field(
        field(
          field(event, "timerStartedEventAttributes"),
          "startToFireTimeout",
        ),
        "seconds",
      ),
    );
    return Number.isFinite(seconds) && seconds === 15 * 60;
  }).length;
}

async function runWorker<T>(
  scenario: Scenario,
  workflow: () => Promise<T>,
  workflowId: string,
): Promise<T> {
  const worker = await Worker.create({
    connection: testEnv.nativeConnection,
    taskQueue: TASK_QUEUE,
    workflowBundle: await workflowBundleFor(
      new URL("../index.ts", import.meta.url).pathname,
    ),
    activities: makeActivities(scenario),
  });
  return worker.runUntil(() =>
    testEnv.client.workflow.execute(workflow, {
      taskQueue: TASK_QUEUE,
      workflowId,
    }),
  );
}

async function workflowFailureCause(
  execution: Promise<unknown>,
): Promise<unknown> {
  let failure: unknown;
  try {
    await execution;
  } catch (error) {
    failure = error;
  }
  if (!(failure instanceof Error)) {
    throw new TypeError("Expected workflow execution to fail");
  }
  return failure.cause;
}

function describeFailure(value: unknown): string {
  return value instanceof Error
    ? `${value.constructor.name}: ${value.message}`
    : String(value);
}

function expectNonRetryable(
  failure: unknown,
  expectedType: string,
  expectedMessage: string,
): void {
  if (!(failure instanceof ApplicationFailure)) {
    throw new TypeError(
      `Expected a non-retryable ApplicationFailure, got ${describeFailure(failure)}`,
    );
  }
  expect(failure.type).toBe(expectedType);
  expect(failure.nonRetryable).toBe(true);
  expect(failure.message).toBe(expectedMessage);
}

/** The workflow's own code threw: the run's failure cause is the failure itself. */
async function expectNonRetryableApplicationFailure(
  execution: Promise<unknown>,
  expectedType: string,
  expectedMessage: string,
): Promise<void> {
  expectNonRetryable(
    await workflowFailureCause(execution),
    expectedType,
    expectedMessage,
  );
}

/**
 * An activity threw and the workflow let it propagate: Temporal reports the
 * run's cause as the ActivityFailure, which in turn wraps the activity's own
 * failure. Asserting the whole chain keeps "which activity ended the run, and
 * was it retried" part of the contract.
 */
async function expectNonRetryableActivityFailure(
  execution: Promise<unknown>,
  expected: { activityType: string; type: string; message: string },
): Promise<void> {
  const cause = await workflowFailureCause(execution);
  if (!(cause instanceof ActivityFailure)) {
    throw new TypeError(
      `Expected workflow failure to be caused by an ActivityFailure, got ${describeFailure(cause)}`,
    );
  }
  expect(cause.activityType).toBe(expected.activityType);
  expect(cause.retryState).toBe(RetryState.NON_RETRYABLE_FAILURE);
  expectNonRetryable(cause.cause, expected.type, expected.message);
}

describe("floorPreheatHoldChunks", () => {
  test("new runs hold 120 minutes and replayed runs keep 195", () => {
    expect(floorPreheatHoldChunks(true)).toBe(FLOOR_PREHEAT_CHUNKS);
    expect(floorPreheatHoldChunks(false)).toBe(FLOOR_PREHEAT_LEGACY_CHUNKS);
    expect(FLOOR_PREHEAT_CHUNKS * 15).toBe(120);
    expect(FLOOR_PREHEAT_LEGACY_CHUNKS * 15).toBe(195);
  });
});

describe("shouldHeatFloor", () => {
  test("heats at or below either threshold, skips above both", () => {
    expect(shouldHeatFloor({ indoorC: 20, outdoorC: 26 })).toBe(true);
    expect(shouldHeatFloor({ indoorC: 18, outdoorC: 26 })).toBe(true);
    expect(shouldHeatFloor({ indoorC: 26, outdoorC: 15 })).toBe(true);
    expect(shouldHeatFloor({ indoorC: 26, outdoorC: 10 })).toBe(true);
    expect(shouldHeatFloor({ indoorC: 20.1, outdoorC: 15.1 })).toBe(false);
    expect(shouldHeatFloor({ indoorC: 26, outdoorC: 28 })).toBe(false);
  });
});

describe("floor heat weather inputs", () => {
  test(
    "fails non-retryably when zone coordinates are malformed",
    async () => {
      const scenario = makeScenario(
        { indoorC: 18, outdoorC: 5 },
        { latitude: "47.6", longitude: -122.3 },
      );
      await expectNonRetryableApplicationFailure(
        runWorker(
          scenario,
          goodMorningPreheat,
          `preheat-invalid-zone-${crypto.randomUUID()}`,
        ),
        "HomeZoneAttributesError",
        "Home Assistant zone.home attributes must include numeric latitude and longitude",
      );
      expect(climateCalls(scenario)).toEqual([]);
    },
    WORKFLOW_TEST_TIMEOUT_MS,
  );
});

describe("goodMorningPreheat", () => {
  test(
    "skips heat with a warning outcome when the weather API is down",
    async () => {
      const scenario = makeScenario({ indoorC: 18, outdoorC: 5 });
      scenario.weatherFailure = weatherOutage();
      await runWorker(
        scenario,
        goodMorningPreheat,
        `preheat-weather-outage-${crypto.randomUUID()}`,
      );
      expect(scenario.weatherAttempts).toBe(4);
      expect(climateCalls(scenario)).toEqual([]);
      expect(scenario.outcomes).toEqual([
        {
          workflow: "goodMorningPreheat",
          outcome: "skipped",
          reason: "weather-unavailable",
        },
      ]);
    },
    WORKFLOW_TEST_TIMEOUT_MS,
  );

  test(
    "skips without touching the thermostat on a warm morning",
    async () => {
      const scenario = makeScenario({ indoorC: 26, outdoorC: 28 });
      await runWorker(
        scenario,
        goodMorningPreheat,
        `preheat-warm-${crypto.randomUUID()}`,
      );
      expect(climateCalls(scenario)).toEqual([]);
      expect(scenario.outcomes).toEqual([
        {
          workflow: "goodMorningPreheat",
          outcome: "skipped",
          reason: "not-cold",
        },
      ]);
    },
    WORKFLOW_TEST_TIMEOUT_MS,
  );

  test(
    "heats to 30°C when the bathroom air is cold",
    async () => {
      const scenario = makeScenario({ indoorC: 18, outdoorC: 28 });
      const workflowId = `preheat-cold-indoor-${crypto.randomUUID()}`;
      await runWorker(scenario, goodMorningPreheat, workflowId);
      const calls = climateCalls(scenario);
      expect(calls[0]).toEqual({
        domain: "climate",
        service: "set_temperature",
        data: {
          entity_id: "climate.master_bathroom",
          temperature: 30,
          hvac_mode: "heat",
        },
      });
      expect(calls.at(-1)?.service).toBe("turn_off");
      const history = await testEnv.client.workflow
        .getHandle(workflowId)
        .fetchHistory();
      expect(quarterHourTimers(history)).toBe(FLOOR_PREHEAT_CHUNKS);
      expect(scenario.outcomes).toEqual([
        {
          workflow: "goodMorningPreheat",
          outcome: "executed",
          reason: "preheat-complete",
        },
      ]);
    },
    WORKFLOW_TEST_TIMEOUT_MS,
  );

  test(
    "heats when it is cold outside even if the bathroom is warm",
    async () => {
      const scenario = makeScenario({ indoorC: 22, outdoorC: 10 });
      await runWorker(
        scenario,
        goodMorningPreheat,
        `preheat-cold-outdoor-${crypto.randomUUID()}`,
      );
      expect(climateCalls(scenario)[0]?.service).toBe("set_temperature");
      expect(scenario.outcomes).toEqual([
        {
          workflow: "goodMorningPreheat",
          outcome: "executed",
          reason: "preheat-complete",
        },
      ]);
    },
    WORKFLOW_TEST_TIMEOUT_MS,
  );
});

/** A wake run that skipped heat but still turned it off and ran the routine. */
function expectDegradedWakeRoutine(
  scenario: ReturnType<typeof makeScenario>,
  reason: string,
) {
  expect(climateCalls(scenario)).toEqual([TURN_OFF_MASTER_BATHROOM]);
  expect(scenario.notifications).toEqual(["Good Morning"]);
  expect(
    scenario.serviceCalls.some(
      (call) => call.domain === "media_player" && call.service === "play_media",
    ),
  ).toBe(true);
  expect(scenario.outcomes).toEqual([
    { workflow: "goodMorningWakeUp", outcome: "executed", reason },
  ]);
}

describe("goodMorningWakeUp", () => {
  test(
    "keeps the wake routine running with heat skipped when the weather API is down",
    async () => {
      const scenario = makeScenario({ indoorC: 18, outdoorC: 5 });
      scenario.weatherFailure = weatherOutage();

      const workflowId = `wake-weather-outage-${crypto.randomUUID()}`;
      await runWorker(scenario, goodMorningWakeUp, workflowId);

      expect(scenario.weatherAttempts).toBe(4);
      expectDegradedWakeRoutine(
        scenario,
        "wake-routine-complete-weather-unavailable",
      );

      // The recorded history (including the patch marker) must replay.
      const history = await testEnv.client.workflow
        .getHandle(workflowId)
        .fetchHistory();
      const weatherScheduled = history.events?.find(
        (event) =>
          event.activityTaskScheduledEventAttributes?.activityType?.name ===
          "getOutdoorTemperatureC",
      );
      const weatherRetryPolicy =
        weatherScheduled?.activityTaskScheduledEventAttributes?.retryPolicy;
      expect(Number(weatherRetryPolicy?.initialInterval?.seconds)).toBe(15);
      expect(weatherRetryPolicy).toMatchObject({
        backoffCoefficient: 2,
        maximumAttempts: 4,
      });
      await Worker.runReplayHistory(
        {
          workflowBundle: await workflowBundleFor(
            new URL("../index.ts", import.meta.url).pathname,
          ),
        },
        history,
      );
    },
    WORKFLOW_TEST_TIMEOUT_MS,
  );

  test(
    "still fails on an untyped weather failure instead of degrading",
    async () => {
      const scenario = makeScenario({ indoorC: 18, outdoorC: 5 });
      scenario.weatherFailure = ApplicationFailure.nonRetryable(
        "malformed body",
        "ZodError",
      );
      await expectNonRetryableActivityFailure(
        runWorker(
          scenario,
          goodMorningWakeUp,
          `wake-weather-contract-${crypto.randomUUID()}`,
        ),
        {
          activityType: "getOutdoorTemperatureC",
          type: "ZodError",
          message: "malformed body",
        },
      );
      // Non-retryable: one attempt, and nothing of the wake routine ran.
      expect(scenario.weatherAttempts).toBe(1);
      expect(scenario.notifications).toEqual([]);
      expect(scenario.outcomes).toEqual([]);
    },
    WORKFLOW_TEST_TIMEOUT_MS,
  );

  test(
    "keeps the turn-off backstop while skipping heat when temperature is unavailable",
    async () => {
      const scenario = makeScenario({ indoorC: 18, outdoorC: 5 });
      scenario.indoorState = "unavailable";

      await runWorker(
        scenario,
        goodMorningWakeUp,
        "wake-temperature-unavailable-" + crypto.randomUUID(),
      );

      expectDegradedWakeRoutine(
        scenario,
        "wake-routine-complete-temperature-unavailable",
      );
    },
    WORKFLOW_TEST_TIMEOUT_MS,
  );

  test(
    "fails non-retryably for unrelated climate decision failures",
    async () => {
      const scenario = makeScenario(
        { indoorC: 18, outdoorC: 5 },
        { latitude: "47.6", longitude: -122.3 },
      );
      await expectNonRetryableApplicationFailure(
        runWorker(
          scenario,
          goodMorningWakeUp,
          `wake-invalid-zone-${crypto.randomUUID()}`,
        ),
        "HomeZoneAttributesError",
        "Home Assistant zone.home attributes must include numeric latitude and longitude",
      );
      expect(scenario.notifications).toEqual([]);
      expect(climateCalls(scenario)).toEqual([]);
    },
    WORKFLOW_TEST_TIMEOUT_MS,
  );

  test(
    "degrades when the temperature entity is missing from Home Assistant",
    async () => {
      const scenario = makeScenario({ indoorC: 18, outdoorC: 5 });
      scenario.indoorState = MISSING_ENTITY;

      await runWorker(
        scenario,
        goodMorningWakeUp,
        `wake-temperature-missing-${crypto.randomUUID()}`,
      );

      // The shared Home Assistant retry policy still applies, so a
      // transiently missing entity during an HA restart recovers instead of
      // degrading.
      expect(scenario.temperatureReadAttempts).toBe(
        HA_READ_RETRY.maximumAttempts,
      );
      expect(climateCalls(scenario)).toEqual([TURN_OFF_MASTER_BATHROOM]);
      expect(scenario.notifications).toEqual(["Good Morning"]);
      expect(scenario.outcomes).toEqual([
        {
          workflow: "goodMorningWakeUp",
          outcome: "executed",
          reason: "wake-routine-complete-temperature-unavailable",
        },
      ]);
    },
    WORKFLOW_TEST_TIMEOUT_MS,
  );

  test(
    "fails non-retryably on a corrupt temperature state instead of degrading",
    async () => {
      const scenario = makeScenario({ indoorC: 18, outdoorC: 5 });
      scenario.indoorState = "error";

      await expectNonRetryableApplicationFailure(
        runWorker(
          scenario,
          goodMorningWakeUp,
          `wake-corrupt-temperature-${crypto.randomUUID()}`,
        ),
        "TemperatureSensorStateError",
        "Temperature sensor sensor.master_bathroom_temperature has a non-numeric state: error",
      );
      expect(scenario.notifications).toEqual([]);
      expect(climateCalls(scenario)).toEqual([]);
    },
    WORKFLOW_TEST_TIMEOUT_MS,
  );

  test(
    "runs the wake routine without heat on a warm morning",
    async () => {
      const scenario = makeScenario({ indoorC: 26, outdoorC: 28 });
      await runWorker(
        scenario,
        goodMorningWakeUp,
        `wake-warm-${crypto.randomUUID()}`,
      );
      expect(climateCalls(scenario)).toEqual([TURN_OFF_MASTER_BATHROOM]);
      expect(scenario.notifications).toEqual(["Good Morning"]);
      expect(
        scenario.serviceCalls.some(
          (call) => call.domain === "scene" && call.service === "turn_on",
        ),
      ).toBe(true);
      expect(scenario.outcomes).toEqual([
        {
          workflow: "goodMorningWakeUp",
          outcome: "executed",
          reason: "wake-routine-complete-no-heat",
        },
      ]);
    },
    WORKFLOW_TEST_TIMEOUT_MS,
  );

  test(
    "heats through the wake window on a cold morning",
    async () => {
      const scenario = makeScenario({ indoorC: 18, outdoorC: 5 });
      await runWorker(
        scenario,
        goodMorningWakeUp,
        `wake-cold-${crypto.randomUUID()}`,
      );
      const calls = climateCalls(scenario);
      expect(calls[0]?.service).toBe("set_temperature");
      expect(calls.at(-1)?.service).toBe("turn_off");
      expect(scenario.outcomes).toEqual([
        {
          workflow: "goodMorningWakeUp",
          outcome: "executed",
          reason: "wake-routine-complete",
        },
      ]);
    },
    WORKFLOW_TEST_TIMEOUT_MS,
  );
});

describe("goodMorningGetUp", () => {
  test(
    "joins the available bathroom speaker and completes normally",
    async () => {
      const scenario = makeScenario({ indoorC: 26, outdoorC: 28 });

      await runWorker(
        scenario,
        goodMorningGetUp,
        `getup-complete-${crypto.randomUUID()}`,
      );

      expect(
        scenario.serviceCalls.some(
          (call) => call.domain === "media_player" && call.service === "join",
        ),
      ).toBe(true);
      expect(
        scenario.serviceCalls.filter(
          (call) =>
            call.domain === "media_player" && call.service === "volume_up",
        ),
      ).toHaveLength(4);
      expect(scenario.outcomes).toEqual([
        {
          workflow: "goodMorningGetUp",
          outcome: "executed",
          reason: "getup-routine-complete",
        },
      ]);
    },
    WORKFLOW_TEST_TIMEOUT_MS,
  );

  test(
    "continues with bedroom playback when the optional join fails",
    async () => {
      const scenario = makeScenario({ indoorC: 26, outdoorC: 28 });
      scenario.mediaPlayerFailures.add("join:media_player.bedroom");

      await runWorker(
        scenario,
        goodMorningGetUp,
        `getup-join-degraded-${crypto.randomUUID()}`,
      );

      expect(
        scenario.serviceCalls.filter(
          (call) =>
            call.domain === "media_player" && call.service === "volume_up",
        ),
      ).toHaveLength(2);
      expect(scenario.outcomes).toEqual([
        {
          workflow: "goodMorningGetUp",
          outcome: "executed",
          reason: "getup-routine-complete-optional-media-degraded",
        },
      ]);
    },
    WORKFLOW_TEST_TIMEOUT_MS,
  );

  test(
    "skips an optional player whose volume setup fails",
    async () => {
      const scenario = makeScenario({ indoorC: 26, outdoorC: 28 });
      scenario.mediaPlayerFailures.add(
        "volume_set:media_player.master_bathroom",
      );

      await runWorker(
        scenario,
        goodMorningGetUp,
        `getup-volume-degraded-${crypto.randomUUID()}`,
      );

      expect(
        scenario.serviceCalls.some(
          (call) => call.domain === "media_player" && call.service === "join",
        ),
      ).toBe(false);
      expect(scenario.outcomes).toEqual([
        {
          workflow: "goodMorningGetUp",
          outcome: "executed",
          reason: "getup-routine-complete-optional-media-degraded",
        },
      ]);
    },
    WORKFLOW_TEST_TIMEOUT_MS,
  );

  test(
    "still fails when required bedroom playback fails",
    async () => {
      const scenario = makeScenario({ indoorC: 26, outdoorC: 28 });
      scenario.mediaPlayerFailures.add("volume_up:media_player.bedroom");

      await expect(
        runWorker(
          scenario,
          goodMorningGetUp,
          `getup-bedroom-failure-${crypto.randomUUID()}`,
        ),
      ).rejects.toThrow();
      expect(scenario.outcomes).toEqual([]);
    },
    WORKFLOW_TEST_TIMEOUT_MS,
  );
});
