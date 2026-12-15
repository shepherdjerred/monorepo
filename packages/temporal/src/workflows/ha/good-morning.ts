import {
  ActivityFailure,
  ApplicationFailure,
  log,
  patched,
  proxyActivities,
  sleep,
} from "@temporalio/workflow";
import { z } from "zod";
import {
  anyoneHome,
  callOptionalMediaPlayerService,
  callServiceUnchecked,
  getEntityState,
  sendNotification,
  setOutcome,
  volumeUpBy,
} from "./util.ts";
import type { WeatherActivities } from "#activities/weather.ts";
import {
  HA_ENTITY_NOT_FOUND_ERROR_TYPE,
  HA_OPTIONAL_MEDIA_PLAYER_ERROR_TYPE,
  OUTDOOR_WEATHER_UNAVAILABLE_ERROR_TYPE,
} from "#shared/infra/ha-errors.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const weatherActivities = proxyActivities<WeatherActivities>({
  taskQueue: TASK_QUEUES.HOME,
  startToCloseTimeout: "30 seconds",
  retry: {
    initialInterval: "15 seconds",
    backoffCoefficient: 2,
    maximumAttempts: 4,
  },
});

const BEDROOM_MEDIA = "media_player.bedroom" as const;
// This optional player may be missing or unavailable while HA/Sonos reloads;
// get-up degrades to Bedroom-only playback when that happens.
const MASTER_BATHROOM_MEDIA = "media_player.master_bathroom" as const;
const EXTRA_MEDIA_PLAYERS = [MASTER_BATHROOM_MEDIA] as const;
const BEDROOM_DIMMED = "scene.bedroom_dimmed" as const;
const BEDROOM_BRIGHT = "scene.bedroom_bright" as const;
const MASTER_BATHROOM_HEAT = "climate.master_bathroom" as const;
const MASTER_BATHROOM_AIR_TEMP = "sensor.master_bathroom_temperature" as const;
const HOME_ZONE = "zone.home" as const;
// The INF-V1 floor heater's true max is 40°C. Upstream kgelinas/Mysa_HA capped
// it at 30°C (issue #16); the fix (PR #18) was closed unmerged and upstream is
// stale, so the GitOps-managed Mysa integration carries a checked-in
// setpoint-limit patch that exposes the device's real range. The morning
// target is now 30°C (was 40°C until 2026-07) — warm feet without the
// multi-hour 40°C preheat, and only on cold mornings (see shouldHeatFloor).
const MORNING_HEAT_TEMP_C = 30;
// Cold-morning thresholds (user-tuned 2026-07): heat when the bathroom air is
// at/below 20°C OR the outdoor temperature is at/below 15°C.
const HEAT_INDOOR_THRESHOLD_C = 20;
const HEAT_OUTDOOR_THRESHOLD_C = 15;
const MORNING_HEAT_DURATION = "60 minutes" as const;
// 12 Oct–24 Nov 2026, 39 heating sessions: the floor reached 28°C within
// 60 minutes every time (median 40, coldest starts ~21°C took 50–60). The
// 2h15m lead was sized for the retired 40°C target. Preheat now starts at
// 07:00, one hour before the 08:00 wake, and new runs hold 120 minutes so
// the backstop is 09:00. Histories that started on the 195-minute hold keep
// that length via patched().
const PREHEAT_HOLD_CHUNK = "15 minutes" as const;
export const FLOOR_PREHEAT_HOLD_PATCH = "floor-preheat-120m";
export const FLOOR_PREHEAT_LEGACY_CHUNKS = 13;
export const FLOOR_PREHEAT_CHUNKS = 8;

export function floorPreheatHoldChunks(shortHold: boolean): number {
  return shortHold ? FLOOR_PREHEAT_CHUNKS : FLOOR_PREHEAT_LEGACY_CHUNKS;
}

const WAKE_MEDIA = {
  media_content_id: "FV:2/5",
  media_content_type: "favorite_item_id",
};

const HomeZoneAttributes = z.object({
  latitude: z.number(),
  longitude: z.number(),
});

export function shouldHeatFloor(temps: {
  indoorC: number;
  outdoorC: number;
}): boolean {
  return (
    temps.indoorC <= HEAT_INDOOR_THRESHOLD_C ||
    temps.outdoorC <= HEAT_OUTDOOR_THRESHOLD_C
  );
}

// Home Assistant's two "there is no reading" states. Anything else non-numeric
// is a corrupt/unexpected value, which must fail rather than degrade.
const HA_NO_READING_STATES = new Set(["unavailable", "unknown"]);

function parseTemperatureC(entityId: string, raw: string): number {
  const value = Number.parseFloat(raw);
  if (!Number.isFinite(value)) {
    const noReading = HA_NO_READING_STATES.has(raw.trim().toLowerCase());
    throw ApplicationFailure.nonRetryable(
      `Temperature sensor ${entityId} has ${noReading ? "no reading" : "a non-numeric state"}: ${raw}`,
      noReading
        ? "TemperatureSensorUnavailableError"
        : "TemperatureSensorStateError",
    );
  }
  return value;
}

function parseHomeZoneCoordinates(
  attributes: Record<string, unknown>,
): z.infer<typeof HomeZoneAttributes> {
  const result = HomeZoneAttributes.safeParse(attributes);
  if (!result.success) {
    throw ApplicationFailure.nonRetryable(
      "Home Assistant zone.home attributes must include numeric latitude and longitude",
      "HomeZoneAttributesError",
    );
  }
  return result.data;
}

function isApplicationFailureOfType(error: unknown, type: string): boolean {
  if (!(error instanceof ActivityFailure)) {
    return false;
  }
  const cause = error.cause;
  return cause instanceof ApplicationFailure && cause.type === type;
}

function isMissingEntityFailure(error: unknown): boolean {
  return isApplicationFailureOfType(error, HA_ENTITY_NOT_FOUND_ERROR_TYPE);
}

// Histories recorded before this patch ended the run when the weather activity
// exhausted its retries; those must keep failing on replay.
const WEATHER_OUTAGE_PATCH = "good-morning-weather-outage-v1";

function isOutdoorWeatherUnavailableFailure(error: unknown): boolean {
  return (
    isApplicationFailureOfType(error, OUTDOOR_WEATHER_UNAVAILABLE_ERROR_TYPE) &&
    patched(WEATHER_OUTAGE_PATCH)
  );
}

function isOptionalMediaPlayerFailure(error: unknown): boolean {
  return isApplicationFailureOfType(error, HA_OPTIONAL_MEDIA_PLAYER_ERROR_TYPE);
}

async function tryOptionalMediaPlayerService(
  service: string,
  data: Record<string, unknown>,
): Promise<boolean> {
  try {
    await callOptionalMediaPlayerService(service, data);
    return true;
  } catch (error: unknown) {
    if (!isOptionalMediaPlayerFailure(error)) {
      throw error;
    }
    log.warn(
      `good_morning_get_up: optional media_player.${service} unavailable; continuing without that speaker`,
    );
    return false;
  }
}

// A total Mysa setup failure removes the entity outright instead of leaving it
// in `unavailable`, which is the same degraded condition from the wake
// routine's point of view. The activity failure is retryable, so this only
// fires once the entity is still gone after the full retry budget. Only this
// read is wrapped, so a missing zone.home stays a hard failure rather than
// silently degrading the heat decision.
async function readIndoorTemperatureC(): Promise<number> {
  try {
    const state = await getEntityState(MASTER_BATHROOM_AIR_TEMP);
    return parseTemperatureC(MASTER_BATHROOM_AIR_TEMP, state.state);
  } catch (error: unknown) {
    if (isMissingEntityFailure(error)) {
      throw ApplicationFailure.nonRetryable(
        `Temperature sensor ${MASTER_BATHROOM_AIR_TEMP} is missing from Home Assistant`,
        "TemperatureSensorUnavailableError",
      );
    }
    throw error;
  }
}

// Reads the bathroom air sensor and the outdoor temperature (Open-Meteo at the
// zone.home coordinates — HA has no weather integration) and decides whether
// the morning floor heat is worth running. Every read failure propagates; only
// goodMorningWakeUp decides which of them it is willing to degrade around.
async function floorHeatDecision(): Promise<{
  heat: boolean;
  indoorC: number;
  outdoorC: number;
}> {
  const [indoorC, zoneState] = await Promise.all([
    readIndoorTemperatureC(),
    getEntityState(HOME_ZONE),
  ]);
  const { latitude, longitude } = parseHomeZoneCoordinates(
    zoneState.attributes,
  );
  const outdoorC = await weatherActivities.getOutdoorTemperatureC(
    latitude,
    longitude,
  );
  return { heat: shouldHeatFloor({ indoorC, outdoorC }), indoorC, outdoorC };
}

// Fires at 07:00 so the bathroom floor is near 30°C by the 08:00 wake.
// Skips entirely on warm mornings (shouldHeatFloor). Owns its own turn-off
// so the heat can't stay on if the wake run never fires; the wake run's
// turn-off at 09:00 is an idempotent no-op on an already-off thermostat.
// The hold re-checks presence every chunk and aborts early if the house
// empties mid-preheat.
export async function goodMorningPreheat(): Promise<void> {
  if (!(await anyoneHome())) {
    log.info("Good-morning preheat skipped", { reason: "no-one-home" });
    await setOutcome("skipped", "no-one-home");
    return;
  }

  let decision: Awaited<ReturnType<typeof floorHeatDecision>>;
  try {
    decision = await floorHeatDecision();
  } catch (error: unknown) {
    // Preheat only exists to heat the floor, and goodMorningWakeUp re-asserts
    // the setpoint on cold mornings, so an upstream weather outage skips heat
    // with a warning instead of failing the run and alerting on a third party.
    if (!isOutdoorWeatherUnavailableFailure(error)) {
      throw error;
    }
    log.warn(
      "good_morning_preheat: outdoor weather unavailable, skipping heat",
    );
    await setOutcome("skipped", "weather-unavailable");
    return;
  }
  if (!decision.heat) {
    log.info(
      `good_morning_preheat: not cold (indoor ${String(decision.indoorC)}°C, outdoor ${String(decision.outdoorC)}°C), skipping heat`,
    );
    await setOutcome("skipped", "not-cold");
    return;
  }

  await callServiceUnchecked("climate", "set_temperature", {
    entity_id: MASTER_BATHROOM_HEAT,
    temperature: MORNING_HEAT_TEMP_C,
    hvac_mode: "heat",
  });

  const holdChunks = floorPreheatHoldChunks(patched(FLOOR_PREHEAT_HOLD_PATCH));
  for (let chunk = 0; chunk < holdChunks; chunk += 1) {
    await sleep(PREHEAT_HOLD_CHUNK);
    if (!(await anyoneHome())) {
      log.info("Good-morning preheat stopped", {
        reason: "everyone-left-mid-hold",
      });
      await callServiceUnchecked("climate", "turn_off", {
        entity_id: MASTER_BATHROOM_HEAT,
      });
      await setOutcome("executed", "preheat-aborted-everyone-left");
      return;
    }
  }

  await callServiceUnchecked("climate", "turn_off", {
    entity_id: MASTER_BATHROOM_HEAT,
  });
  await setOutcome("executed", "preheat-complete");
}

export async function goodMorningWakeUp(): Promise<void> {
  if (!(await anyoneHome())) {
    log.info("Good-morning wake-up skipped", { reason: "no-one-home" });
    await setOutcome("skipped", "no-one-home");
    return;
  }

  // Re-assert the heat setpoint on cold mornings (goodMorningPreheat normally
  // started it at 07:00; this is the fallback if that run was skipped or
  // paused). On warm mornings the heat stays off; the rest of the wake
  // routine (notification, media, lights) is unconditional.
  let heat: boolean;
  let sensorUnavailable = false;
  let weatherUnavailable = false;
  try {
    const decision = await floorHeatDecision();
    heat = decision.heat;
    if (heat) {
      await callServiceUnchecked("climate", "set_temperature", {
        entity_id: MASTER_BATHROOM_HEAT,
        temperature: MORNING_HEAT_TEMP_C,
        hvac_mode: "heat",
      });
    } else {
      log.info(
        `good_morning_wake_up: not cold (indoor ${String(decision.indoorC)}°C, outdoor ${String(decision.outdoorC)}°C), heat stays off`,
      );
    }
  } catch (error: unknown) {
    if (isOutdoorWeatherUnavailableFailure(error)) {
      weatherUnavailable = true;
      heat = false;
      log.warn(
        "good_morning_wake_up: outdoor weather unavailable, skipping heat activation and continuing wake routine",
      );
    } else if (
      error instanceof ApplicationFailure &&
      error.type === "TemperatureSensorUnavailableError"
    ) {
      sensorUnavailable = true;
      heat = false;
      log.warn(
        "good_morning_wake_up: bathroom temperature unavailable, skipping heat activation and continuing wake routine",
      );
    } else {
      throw error;
    }
  }

  await sendNotification("Good Morning", "Good Morning! Time to wake up.");

  await callServiceUnchecked("media_player", "unjoin", {
    entity_id: BEDROOM_MEDIA,
  });
  await sleep("5 seconds");
  await callServiceUnchecked("media_player", "volume_set", {
    entity_id: BEDROOM_MEDIA,
    volume_level: 0,
  });
  await sleep("2 seconds");
  await callServiceUnchecked("media_player", "play_media", {
    entity_id: BEDROOM_MEDIA,
    media: WAKE_MEDIA,
  });
  await callServiceUnchecked("media_player", "shuffle_set", {
    entity_id: BEDROOM_MEDIA,
    shuffle: true,
  });
  await volumeUpBy(BEDROOM_MEDIA, 3, 5);

  await callServiceUnchecked("scene", "turn_on", {
    entity_id: BEDROOM_DIMMED,
    transition: 3,
  });

  // Wait through the heat window, then always turn the thermostat off. The
  // unconditional cleanup recovers a preheat run that set the thermostat but
  // failed or was cancelled before its own backstop, even if this second
  // temperature reading is now warm or unavailable — the sensor degradation
  // only suppresses climate decisions, never this cleanup.
  await sleep(MORNING_HEAT_DURATION);
  await callServiceUnchecked("climate", "turn_off", {
    entity_id: MASTER_BATHROOM_HEAT,
  });
  await setOutcome(
    "executed",
    sensorUnavailable
      ? "wake-routine-complete-temperature-unavailable"
      : weatherUnavailable
        ? "wake-routine-complete-weather-unavailable"
        : heat
          ? "wake-routine-complete"
          : "wake-routine-complete-no-heat",
  );
}

async function joinAvailableExtraPlayers(): Promise<{
  joinedExtraPlayers: string[];
  mediaDegraded: boolean;
}> {
  let mediaDegraded = false;
  const availableExtraPlayers: string[] = [];
  for (const player of EXTRA_MEDIA_PLAYERS) {
    const available = await tryOptionalMediaPlayerService("volume_set", {
      entity_id: player,
      volume_level: 0,
    });
    if (available) {
      availableExtraPlayers.push(player);
    } else {
      mediaDegraded = true;
    }
  }

  if (availableExtraPlayers.length === 0) {
    return { joinedExtraPlayers: [], mediaDegraded };
  }
  const joined = await tryOptionalMediaPlayerService("join", {
    entity_id: BEDROOM_MEDIA,
    group_members: availableExtraPlayers,
  });
  return joined
    ? { joinedExtraPlayers: availableExtraPlayers, mediaDegraded }
    : { joinedExtraPlayers: [], mediaDegraded: true };
}

async function rampGetUpVolume(
  allPlayers: readonly string[],
): Promise<boolean> {
  let mediaDegraded = false;
  for (let step = 0; step < 2; step += 1) {
    for (const player of allPlayers) {
      if (player === BEDROOM_MEDIA) {
        await callServiceUnchecked("media_player", "volume_up", {
          entity_id: player,
        });
      } else if (
        !(await tryOptionalMediaPlayerService("volume_up", {
          entity_id: player,
        }))
      ) {
        mediaDegraded = true;
      }
    }
    if (step < 1) {
      await sleep("5 seconds");
    }
  }
  return mediaDegraded;
}

export async function goodMorningGetUp(): Promise<void> {
  if (!(await anyoneHome())) {
    log.info("Good-morning get-up skipped", { reason: "no-one-home" });
    await setOutcome("skipped", "no-one-home");
    return;
  }

  await callServiceUnchecked("scene", "turn_on", {
    entity_id: BEDROOM_BRIGHT,
    transition: 60,
  });

  const { joinedExtraPlayers, mediaDegraded: joinDegraded } =
    await joinAvailableExtraPlayers();
  const rampDegraded = await rampGetUpVolume([
    BEDROOM_MEDIA,
    ...joinedExtraPlayers,
  ]);
  await setOutcome(
    "executed",
    joinDegraded || rampDegraded
      ? "getup-routine-complete-optional-media-degraded"
      : "getup-routine-complete",
  );
}
