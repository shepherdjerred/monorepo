import { describe, expect, test } from "vitest";
import {
  buildWelcomeCandidates,
  buildWelcomeEntries,
  pickWelcomeGreeting,
} from "#src/features/chat/welcome/welcome-greetings.ts";

describe("welcome-greetings", () => {
  test("returns Home for home sessions", () => {
    expect(pickWelcomeGreeting({ kind: "home", clockMs: Date.now() })).toBe(
      "Home",
    );
  });

  test("weaves live weather, city, time of day, and calendar specials", () => {
    // Dec 31, 2026 at 14:30 local
    const nye = new Date(2026, 11, 31, 14, 30, 0).getTime();
    const candidates = buildWelcomeCandidates({
      clockMs: nye,
      ambient: {
        city: "Seattle",
        region: "Washington",
        timezone: "America/Los_Angeles",
        weather: {
          condition: "rain",
          label: "Rain",
          temperatureF: 46,
          feelsLikeF: 43,
          isDay: true,
          windMph: 8,
        },
      },
    });
    expect(candidates.some((c) => c.includes("2026"))).toBe(true);
    expect(
      candidates.some((c) => c.includes("Rainy afternoon in Seattle")),
    ).toBe(true);
    expect(candidates.some((c) => c.includes("Good afternoon"))).toBe(true);
  });

  test("falls back gracefully without ambient data", () => {
    const morning = new Date(2026, 4, 12, 9, 15, 0).getTime();
    const greeting = pickWelcomeGreeting({
      kind: "topic",
      clockMs: morning,
      ambient: null,
      seed: 0,
    });
    expect(greeting).toContain("morning");
  });

  test("pairs greeting entries with context-relevant icons", () => {
    const nye = new Date(2026, 11, 31, 14, 30, 0).getTime();
    const entries = buildWelcomeEntries({
      clockMs: nye,
      ambient: {
        city: "Seattle",
        region: "Washington",
        timezone: "America/Los_Angeles",
        weather: {
          condition: "overcast",
          label: "Overcast",
          temperatureF: 45,
          feelsLikeF: 42,
          isDay: true,
          windMph: 6,
        },
      },
    });
    expect(entries.find((e) => e.text.includes("2026"))?.icon).toBe("sparkle");
    expect(entries.find((e) => e.text.includes("Overcast"))?.icon).toBe(
      "cloud",
    );
    expect(entries.find((e) => e.text.includes("Good afternoon"))?.icon).toBe(
      "sun",
    );
  });
});
