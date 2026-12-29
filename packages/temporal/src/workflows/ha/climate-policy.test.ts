import { describe, expect, test } from "vitest";
import {
  climatePhase,
  desiredClimateCommand,
  losAngelesHour,
  type ClimateDecisionInput,
  type RoomClimateState,
} from "./climate-policy.ts";

const OFF: RoomClimateState = {
  mode: "off",
  targetC: undefined,
  currentC: 19,
};

function decide(
  overrides: Partial<ClimateDecisionInput> &
    Pick<ClimateDecisionInput, "room" | "phase">,
): ReturnType<typeof desiredClimateCommand> {
  return desiredClimateCommand({
    occupied: true,
    everyoneConfirmedAway: false,
    outdoorC: 5,
    roomState: OFF,
    ...overrides,
  });
}

describe("losAngelesHour", () => {
  test("uses Pacific time, including daylight saving", () => {
    expect(losAngelesHour(new Date("2026-01-15T15:59:00Z"))).toBe(7);
    expect(losAngelesHour(new Date("2026-01-15T16:00:00Z"))).toBe(8);
    expect(losAngelesHour(new Date("2026-07-15T14:59:00Z"))).toBe(7);
    expect(losAngelesHour(new Date("2026-07-15T15:00:00Z"))).toBe(8);
    expect(losAngelesHour(new Date("2026-11-25T08:00:00Z"))).toBe(0);
  });
});

describe("climatePhase", () => {
  test("splits the clock at 07:00 and noon", () => {
    expect(climatePhase(0)).toBe("sleep");
    expect(climatePhase(6)).toBe("sleep");
    expect(climatePhase(7)).toBe("morning");
    expect(climatePhase(11)).toBe("morning");
    expect(climatePhase(12)).toBe("afternoon");
    expect(climatePhase(23)).toBe("afternoon");
  });
});

describe("desiredClimateCommand", () => {
  test.each(["morning", "afternoon"] as const)(
    "holds the bedroom and living room at 21°C in the %s when it is cold",
    (phase) => {
      expect(decide({ room: "bedroom", phase })).toEqual({
        kind: "heat",
        temperatureC: 21,
      });
      expect(decide({ room: "living_room", phase })).toEqual({
        kind: "heat",
        temperatureC: 21,
      });
    },
  );

  test("sets the bedroom back to 19°C at night and turns living-room heat off", () => {
    expect(
      decide({
        room: "bedroom",
        phase: "sleep",
        roomState: { mode: "heat", targetC: 21, currentC: 21 },
      }),
    ).toEqual({ kind: "heat", temperatureC: 19 });
    expect(
      decide({
        room: "living_room",
        phase: "sleep",
        roomState: { mode: "heat", targetC: 21, currentC: 21 },
      }),
    ).toEqual({ kind: "turn_off" });
    expect(
      decide({
        room: "living_room",
        phase: "sleep",
        roomState: { mode: "off", targetC: undefined, currentC: 19 },
      }),
    ).toEqual({ kind: "noop" });
  });

  test("does not call the service when the unit is already at the setpoint", () => {
    expect(
      decide({
        room: "bedroom",
        phase: "morning",
        roomState: { mode: "heat", targetC: 21, currentC: 20 },
      }),
    ).toEqual({ kind: "noop" });
    expect(
      decide({
        room: "bedroom",
        phase: "sleep",
        roomState: { mode: "heat", targetC: 19, currentC: 18.5 },
      }),
    ).toEqual({ kind: "noop" });
  });

  test("turns heat off only when everyone is confirmed away", () => {
    const away = {
      occupied: false,
      everyoneConfirmedAway: true,
      roomState: { mode: "heat", targetC: 21, currentC: 21 },
    } as const;
    expect(decide({ room: "bedroom", phase: "afternoon", ...away })).toEqual({
      kind: "turn_off",
    });
    expect(decide({ room: "living_room", phase: "sleep", ...away })).toEqual({
      kind: "turn_off",
    });
    expect(
      decide({
        room: "bedroom",
        phase: "afternoon",
        occupied: false,
        everyoneConfirmedAway: true,
        roomState: { mode: "cool", targetC: 24, currentC: 24 },
      }),
    ).toEqual({ kind: "noop" });
    expect(
      decide({
        room: "bedroom",
        phase: "afternoon",
        occupied: false,
        everyoneConfirmedAway: false,
        roomState: { mode: "heat", targetC: 21, currentC: 21 },
      }),
    ).toEqual({ kind: "noop" });
  });

  test("never overwrites cool", () => {
    expect(
      decide({
        room: "bedroom",
        phase: "afternoon",
        roomState: { mode: "cool", targetC: 24, currentC: 19 },
      }),
    ).toEqual({ kind: "noop" });
  });

  test("stays off on a warm day and still heats a cold room without an outdoor reading", () => {
    expect(
      decide({
        room: "bedroom",
        phase: "afternoon",
        outdoorC: 25,
        roomState: { mode: "off", targetC: undefined, currentC: 23 },
      }),
    ).toEqual({ kind: "noop" });
    expect(
      decide({
        room: "bedroom",
        phase: "afternoon",
        outdoorC: undefined,
        roomState: { mode: "off", targetC: undefined, currentC: 23 },
      }),
    ).toEqual({ kind: "noop" });
    expect(
      decide({
        room: "bedroom",
        phase: "afternoon",
        outdoorC: undefined,
        roomState: { mode: "off", targetC: undefined, currentC: 19 },
      }),
    ).toEqual({ kind: "heat", temperatureC: 21 });
  });

  test("lowers an existing heat setpoint at midnight even without outdoor temperature", () => {
    expect(
      decide({
        room: "bedroom",
        phase: "sleep",
        outdoorC: undefined,
        roomState: { mode: "heat", targetC: 21, currentC: 21 },
      }),
    ).toEqual({ kind: "heat", temperatureC: 19 });
  });

  test("does not start heat at night when the room is already at 19°C and the weather is unknown", () => {
    expect(
      decide({
        room: "bedroom",
        phase: "sleep",
        outdoorC: undefined,
        roomState: { mode: "off", targetC: undefined, currentC: 19 },
      }),
    ).toEqual({ kind: "noop" });
  });

  test("sets the office to 23°C in the afternoon even when it's already warm", () => {
    expect(
      decide({
        room: "office",
        phase: "afternoon",
        outdoorC: 25,
        roomState: { mode: "off", targetC: 15, currentC: 24 },
      }),
    ).toEqual({ kind: "heat", temperatureC: 23 });
  });

  test.each(["sleep", "morning"] as const)(
    "turns office heat off during %s even if Jerred is home",
    (phase) => {
      expect(
        decide({
          room: "office",
          phase,
          roomState: { mode: "heat", targetC: 23, currentC: 22 },
        }),
      ).toEqual({ kind: "turn_off" });
    },
  );

  test.each([
    ["confirmed away", false, true, "turn_off"],
    ["unknown presence", false, false, "noop"],
    ["home with the setpoint already correct", true, false, "noop"],
  ] as const)(
    "applies the office window when Jerred is %s",
    (_label, occupied, everyoneConfirmedAway, kind) => {
      expect(
        decide({
          room: "office",
          phase: "afternoon",
          occupied,
          everyoneConfirmedAway,
          roomState: { mode: "heat", targetC: 23, currentC: 22 },
        }),
      ).toEqual({ kind });
    },
  );

  test.each(["unknown", "unavailable"])(
    "keeps the office unchanged when its mode is %s",
    (mode) => {
      expect(
        decide({
          room: "office",
          phase: "afternoon",
          roomState: { mode, targetC: undefined, currentC: undefined },
        }),
      ).toEqual({ kind: "noop" });
    },
  );
});
