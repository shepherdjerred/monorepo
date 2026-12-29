// Day (07:00–24:00 Pacific) holds the living room and bedroom at 21°C.
// Sleep (00:00–07:00) holds the bedroom at 19°C and turns living-room heat off.
// The office thermostat holds 23°C from noon to midnight.
// Away turns off heat only. Cool is never overwritten.

export const DAY_SETPOINT_C = 21;
export const SLEEP_SETPOINT_C = 19;
const OFFICE_SETPOINT_C = 23;
export const HEATING_SEASON_OUTDOOR_C = 18;
export const DAY_START_HOUR = 7;
const OFFICE_START_HOUR = 12;
export const LOS_ANGELES = "America/Los_Angeles";

export type ClimateRoom = "bedroom" | "living_room" | "office";
export type ClimatePhase = "sleep" | "morning" | "afternoon";

export type ClimateCommand =
  | { readonly kind: "noop" }
  | { readonly kind: "heat"; readonly temperatureC: number }
  | { readonly kind: "turn_off" };

export type RoomClimateState = {
  readonly mode: string;
  readonly targetC: number | undefined;
  readonly currentC: number | undefined;
};

export type ClimateDecisionInput = {
  readonly room: ClimateRoom;
  readonly phase: ClimatePhase;
  readonly occupied: boolean;
  readonly everyoneConfirmedAway: boolean;
  readonly outdoorC: number | undefined;
  readonly roomState: RoomClimateState;
};

export function losAngelesHour(now: Date): number {
  const hour = new Intl.DateTimeFormat("en-US", {
    timeZone: LOS_ANGELES,
    hour: "numeric",
    hourCycle: "h23",
  })
    .formatToParts(now)
    .find((part) => part.type === "hour")?.value;
  const parsed = Number(hour);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 23) {
    throw new Error(
      `Could not read the Los Angeles hour from ${now.toISOString()}`,
    );
  }
  return parsed;
}

export function climatePhase(hour: number): ClimatePhase {
  if (hour < DAY_START_HOUR) return "sleep";
  return hour < OFFICE_START_HOUR ? "morning" : "afternoon";
}

function inHeatingSeason(
  outdoorC: number | undefined,
  currentC: number | undefined,
  targetC: number,
): boolean {
  return (
    (outdoorC !== undefined && outdoorC <= HEATING_SEASON_OUTDOOR_C) ||
    (currentC !== undefined && currentC < targetC)
  );
}

const NOOP: ClimateCommand = { kind: "noop" };
const TURN_OFF: ClimateCommand = { kind: "turn_off" };

function heat(temperatureC: number): ClimateCommand {
  return { kind: "heat", temperatureC };
}

function desiredOfficeCommand(input: ClimateDecisionInput): ClimateCommand {
  const { phase, occupied, everyoneConfirmedAway, roomState } = input;
  const { mode, targetC } = roomState;
  if (phase !== "afternoon" || everyoneConfirmedAway) {
    return mode === "heat" ? TURN_OFF : NOOP;
  }
  if (!occupied || (mode !== "off" && mode !== "heat")) return NOOP;
  return mode === "heat" && targetC === OFFICE_SETPOINT_C
    ? NOOP
    : heat(OFFICE_SETPOINT_C);
}

/**
 * Desired command for one room. Already-correct heat is a no-op.
 * Heating season gates entering heat for the bedroom and living room. The
 * office thermostat regulates its own heat once set to its scheduled target.
 */
export function desiredClimateCommand(
  input: ClimateDecisionInput,
  bedroomSleepSetpointC = SLEEP_SETPOINT_C,
): ClimateCommand {
  const { room, phase, occupied, everyoneConfirmedAway, outdoorC, roomState } =
    input;
  const { mode, targetC, currentC } = roomState;

  if (room === "office") return desiredOfficeCommand(input);
  if (!occupied) {
    return everyoneConfirmedAway && mode === "heat" ? TURN_OFF : NOOP;
  }
  if (mode === "cool") return NOOP;
  if (phase === "sleep" && room === "living_room") {
    return mode === "heat" ? TURN_OFF : NOOP;
  }

  const temperatureC =
    phase === "sleep" ? bedroomSleepSetpointC : DAY_SETPOINT_C;
  if (mode === "heat") {
    return targetC === temperatureC ? NOOP : heat(temperatureC);
  }
  return inHeatingSeason(outdoorC, currentC, temperatureC)
    ? heat(temperatureC)
    : NOOP;
}
