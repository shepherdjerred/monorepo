import { describe, expect, test } from "vitest";
import {
  getAmbientContext,
  mapWmoWeatherCode,
} from "#src/server/ambient-context.ts";

describe("mapWmoWeatherCode", () => {
  test("maps WMO codes to readable weather conditions", () => {
    expect(mapWmoWeatherCode(0)).toEqual({
      condition: "clear",
      label: "Clear",
    });
    expect(mapWmoWeatherCode(2)).toEqual({
      condition: "partly_cloudy",
      label: "Partly cloudy",
    });
    expect(mapWmoWeatherCode(45)).toEqual({ condition: "fog", label: "Foggy" });
    expect(mapWmoWeatherCode(53)).toEqual({
      condition: "drizzle",
      label: "Light drizzle",
    });
    expect(mapWmoWeatherCode(63)).toEqual({
      condition: "rain",
      label: "Rain",
    });
    expect(mapWmoWeatherCode(73)).toEqual({
      condition: "snow",
      label: "Snow",
    });
    expect(mapWmoWeatherCode(95)).toEqual({
      condition: "storm",
      label: "Thunderstorms",
    });
  });

  test("returns deterministic synthetic data in fixtureMode", async () => {
    const ambient = await getAmbientContext({ fixtureMode: true });
    expect(ambient.city).toBe("Example City");
    expect(ambient.weather?.condition).toBe("partly_cloudy");
  });
});
