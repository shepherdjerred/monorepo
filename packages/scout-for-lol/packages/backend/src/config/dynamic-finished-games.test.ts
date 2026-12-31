import { afterEach, describe, expect, test } from "vitest";
import { StaticProvider } from "@shepherdjerred/feature-flags/providers/static.ts";
import {
  finishedGamesChecksPerMinute,
  initializeDynamicConfig,
  shutdownDynamicConfig,
} from "#src/config/dynamic.ts";
import { DEFAULT_EXPLORE_QUOTA_LIMITS } from "#src/configuration/explore-quota.ts";

async function start(values: Record<string, number | string>): Promise<void> {
  await initializeDynamicConfig({
    environment: { FEATURE_FLAGS_MODE: "disabled" },
    seed: {
      exploreGuildAllowlist: [],
      exploreQuotaLimits: DEFAULT_EXPLORE_QUOTA_LIMITS,
      exploreModel: "gpt-6-luna",
      llmHourlyTokenBudget: 2_000_000,
      llmDailyTokenBudget: 20_000_000,
      temporalCallGraphTracing: false,
    },
    startPolling: false,
    provider: new StaticProvider(values),
  });
}

afterEach(async () => {
  await shutdownDynamicConfig();
});

describe("finished-games checks per minute", () => {
  test("is 50 before configuration boots and when no flag answers", async () => {
    expect(finishedGamesChecksPerMinute()).toBe(50);
    await start({});
    expect(finishedGamesChecksPerMinute()).toBe(50);
  });

  test("follows its flag", async () => {
    await start({ "scout-finished-games-checks-per-minute": 150 });
    expect(finishedGamesChecksPerMinute()).toBe(150);
  });

  test.each([0, 9, 201, 75.5, "many"])(
    "an invalid value (%s) is refused and the default kept",
    async (value) => {
      await start({ "scout-finished-games-checks-per-minute": value });
      expect(finishedGamesChecksPerMinute()).toBe(50);
    },
  );
});
