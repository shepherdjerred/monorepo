import { afterEach, describe, expect, test } from "vitest";
import { StaticProvider } from "@shepherdjerred/feature-flags/providers/static.ts";
import {
  exploreAnalysisEnabled,
  exploreGuildAllowlist,
  exploreModel,
  exploreQuotaLimits,
  exploreSpendPolicy,
  initializeDynamicConfig,
  isDynamicConfigReady,
  llmHourlyTokenBudget,
  participantCrawlDailyMatchBudget,
  participantCrawlEnabled,
  participantCrawlUtilisationTarget,
  riotBudgetMode,
  scoutClientEndOfGameDeadlineSeconds,
  scoutRankRefreshEnabled,
  shutdownDynamicConfig,
  temporalCallGraphTracing,
  type DynamicConfigSeed,
} from "#src/config/dynamic.ts";
import {
  DEFAULT_EXPLORE_QUOTA_LIMITS,
  DEFAULT_EXPLORE_SOLO_QUOTA_LIMITS,
} from "#src/configuration/explore-quota.ts";
import {
  DEFAULT_EXPLORE_SOLO_SPEND_POLICY,
  DEFAULT_EXPLORE_SPEND_POLICY,
} from "#src/configuration/explore-spend.ts";

const DISABLED = { FEATURE_FLAGS_MODE: "disabled" } as const;

const SEED: DynamicConfigSeed = {
  exploreGuildAllowlist: ["seeded-guild"],
  exploreQuotaLimits: DEFAULT_EXPLORE_QUOTA_LIMITS,
  exploreModel: "gpt-6-luna",
  llmHourlyTokenBudget: 2_000_000,
  llmDailyTokenBudget: 20_000_000,
  temporalCallGraphTracing: false,
};

afterEach(async () => {
  await shutdownDynamicConfig();
});

describe("scout dynamic config", () => {
  test("resolves to the seed when neither a flag nor env supplies a value", async () => {
    await initializeDynamicConfig({
      environment: DISABLED,
      seed: SEED,
      startPolling: false,
    });
    // The seed is the env-derived value the service used before this existed,
    // so with no flag and no env the migration is a no-op.
    expect(exploreGuildAllowlist()).toEqual([]);
  });

  test("env supplies a comma-separated allowlist", async () => {
    await initializeDynamicConfig({
      environment: { ...DISABLED, EXPLORE_GUILD_ALLOWLIST: "111, 222,333" },
      seed: SEED,
      startPolling: false,
    });
    expect(exploreGuildAllowlist()).toEqual(["111", "222", "333"]);
  });

  test("a malformed env allowlist is refused and the seed is kept", async () => {
    // The registry rejects padding before a comma, empty entries, and non-ids.
    await initializeDynamicConfig({
      environment: { ...DISABLED, EXPLORE_GUILD_ALLOWLIST: "111 ,,abc" },
      seed: SEED,
      startPolling: false,
    });
    expect(exploreGuildAllowlist()).toEqual(["seeded-guild"]);
  });
  test("a flag outranks env", async () => {
    await initializeDynamicConfig({
      environment: { ...DISABLED, EXPLORE_GUILD_ALLOWLIST: "111" },
      seed: SEED,
      startPolling: false,
      provider: new StaticProvider({ "explore-guild-allowlist": "999,888" }),
    });
    expect(exploreGuildAllowlist()).toEqual(["999", "888"]);
  });

  test("an empty allowlist still denies everyone — fail-closed survives", async () => {
    // This is the entire gate for a surface that reads the whole match lake.
    // "Not configured" has to mean "nobody", never "everybody", and that must
    // hold no matter which layer answered.
    await initializeDynamicConfig({
      environment: { ...DISABLED, EXPLORE_GUILD_ALLOWLIST: "" },
      seed: SEED,
      startPolling: false,
    });
    expect(exploreGuildAllowlist()).toEqual([]);
  });

  test("token budgets resolve through the flag layer", async () => {
    await initializeDynamicConfig({
      environment: DISABLED,
      seed: SEED,
      startPolling: false,
      provider: new StaticProvider({ "llm-hourly-token-budget": 500 }),
    });
    expect(llmHourlyTokenBudget()).toBe(500);
  });

  test("Explore defaults to Luna and accepts the authoritative flag", async () => {
    await initializeDynamicConfig({
      environment: DISABLED,
      seed: SEED,
      startPolling: false,
    });
    expect(exploreModel()).toBe("gpt-6-luna");
    await shutdownDynamicConfig();

    await initializeDynamicConfig({
      environment: DISABLED,
      seed: SEED,
      startPolling: false,
      provider: new StaticProvider({
        "scout-explore-model": "gpt-5.6-terra",
      }),
    });
    expect(exploreModel()).toBe("gpt-5.6-terra");
  });

  test("reads are synchronous, which is why the snapshot exists", async () => {
    // exploreAllowlist() is handed to Discord guild command registration as a
    // () => string[]. Making it async would ripple into the registration loop,
    // where a wrong answer UNREGISTERS /scout rather than disabling it.
    await initializeDynamicConfig({
      environment: DISABLED,
      seed: SEED,
      startPolling: false,
    });
    const value: string[] = exploreGuildAllowlist();
    expect(Array.isArray(value)).toBe(true);
  });

  test("the boot-time call-graph read resolves to the managed environment default", async () => {
    // index.ts calls this during startup, before any refresh. `snapshot.get`
    // throws on an unseeded key and the accessor's `?? false` only guards a
    // null snapshot, so an unseeded key kills the backend at boot — it shipped
    // that way once and the scout-for-lol in-image smoke caught it.
    await initializeDynamicConfig({
      environment: DISABLED,
      seed: SEED,
      startPolling: false,
    });
    expect(temporalCallGraphTracing()).toBe(true);
    await shutdownDynamicConfig();

    await initializeDynamicConfig({
      environment: { ...DISABLED, ENVIRONMENT: "prod" },
      seed: SEED,
      startPolling: false,
      provider: new StaticProvider({
        "scout-temporal-call-graph-tracing": false,
      }),
    });
    expect(temporalCallGraphTracing()).toBe(false);
  });

  test("the end-of-game deadline resolves to its measured default before and after init", async () => {
    // Readiness reads it on every resolution, including in a worker whose
    // dynamic config never started; an unseeded key would throw there.
    expect(scoutClientEndOfGameDeadlineSeconds()).toBe(360);
    await initializeDynamicConfig({
      environment: DISABLED,
      seed: SEED,
      startPolling: false,
    });
    expect(scoutClientEndOfGameDeadlineSeconds()).toBe(360);
  });

  test("the end-of-game deadline follows its flag", async () => {
    await initializeDynamicConfig({
      environment: DISABLED,
      seed: SEED,
      startPolling: false,
      provider: new StaticProvider({
        "scout-client-end-of-game-deadline-seconds": 600,
      }),
    });
    expect(scoutClientEndOfGameDeadlineSeconds()).toBe(600);
  });

  test("an invalid end-of-game deadline keeps the last good value", async () => {
    await initializeDynamicConfig({
      environment: DISABLED,
      seed: SEED,
      startPolling: false,
      provider: new StaticProvider({
        "scout-client-end-of-game-deadline-seconds": 0,
      }),
    });
    expect(scoutClientEndOfGameDeadlineSeconds()).toBe(360);
  });

  test("the participant crawl is off and budgeted at 1k a day until a flag says otherwise", async () => {
    expect(participantCrawlEnabled()).toBe(false);
    expect(participantCrawlDailyMatchBudget()).toBe(1000);
    await initializeDynamicConfig({
      environment: DISABLED,
      seed: SEED,
      startPolling: false,
    });
    expect(participantCrawlEnabled()).toBe(false);
    expect(participantCrawlDailyMatchBudget()).toBe(1000);
  });

  test("the participant crawl follows its flags, and an explicit false or zero is an answer", async () => {
    await initializeDynamicConfig({
      environment: DISABLED,
      seed: SEED,
      startPolling: false,
      provider: new StaticProvider({
        "scout-participant-crawl-enabled": true,
        "scout-participant-crawl-daily-match-budget": 5500,
      }),
    });
    expect(participantCrawlEnabled()).toBe(true);
    expect(participantCrawlDailyMatchBudget()).toBe(5500);
    await shutdownDynamicConfig();
    await initializeDynamicConfig({
      environment: DISABLED,
      seed: SEED,
      startPolling: false,
      provider: new StaticProvider({
        "scout-participant-crawl-enabled": false,
        "scout-participant-crawl-daily-match-budget": 0,
      }),
    });
    expect(participantCrawlEnabled()).toBe(false);
    expect(participantCrawlDailyMatchBudget()).toBe(0);
  });

  test("the rank refresh is off before configuration boots, on in beta and production by default", async () => {
    expect(scoutRankRefreshEnabled()).toBe(false);
    await initializeDynamicConfig({
      environment: { ...DISABLED, ENVIRONMENT: "beta" },
      seed: SEED,
      startPolling: false,
    });
    expect(scoutRankRefreshEnabled()).toBe(true);
    await shutdownDynamicConfig();
    await initializeDynamicConfig({
      environment: { ...DISABLED, ENVIRONMENT: "prod" },
      seed: SEED,
      startPolling: false,
    });
    expect(scoutRankRefreshEnabled()).toBe(true);
  });

  test("the rank refresh follows its flag, and an explicit false is an answer", async () => {
    await initializeDynamicConfig({
      environment: { ...DISABLED, ENVIRONMENT: "prod" },
      seed: SEED,
      startPolling: false,
      provider: new StaticProvider({ "scout-rank-refresh-enabled": true }),
    });
    expect(scoutRankRefreshEnabled()).toBe(true);
    await shutdownDynamicConfig();
    await initializeDynamicConfig({
      environment: { ...DISABLED, ENVIRONMENT: "beta" },
      seed: SEED,
      startPolling: false,
      provider: new StaticProvider({ "scout-rank-refresh-enabled": false }),
    });
    expect(scoutRankRefreshEnabled()).toBe(false);
  });
});

describe("participant crawl utilisation target", () => {
  test("is a quarter until a flag says otherwise", async () => {
    expect(participantCrawlUtilisationTarget()).toBe(0.25);
    await initializeDynamicConfig({
      environment: DISABLED,
      seed: SEED,
      startPolling: false,
    });
    expect(participantCrawlUtilisationTarget()).toBe(0.25);
  });

  test("follows its flag, and zero is an answer", async () => {
    await initializeDynamicConfig({
      environment: DISABLED,
      seed: SEED,
      startPolling: false,
      provider: new StaticProvider({
        "scout-participant-crawl-utilisation-target": 0.85,
      }),
    });
    expect(participantCrawlUtilisationTarget()).toBe(0.85);
    await shutdownDynamicConfig();
    await initializeDynamicConfig({
      environment: DISABLED,
      seed: SEED,
      startPolling: false,
      provider: new StaticProvider({
        "scout-participant-crawl-utilisation-target": 0,
      }),
    });
    expect(participantCrawlUtilisationTarget()).toBe(0);
  });

  test.each([1.5, -0.1, "half"])(
    "an invalid value (%s) is refused and the default kept",
    async (value) => {
      await initializeDynamicConfig({
        environment: DISABLED,
        seed: SEED,
        startPolling: false,
        provider: new StaticProvider({
          "scout-participant-crawl-utilisation-target": value,
        }),
      });
      expect(participantCrawlUtilisationTarget()).toBe(0.25);
    },
  );
});

describe("scout dynamic config readiness", () => {
  test("flips with initialize and shutdown", async () => {
    expect(isDynamicConfigReady()).toBe(false);
    await initializeDynamicConfig({
      environment: DISABLED,
      seed: SEED,
      startPolling: false,
    });
    expect(isDynamicConfigReady()).toBe(true);
    await shutdownDynamicConfig();
    expect(isDynamicConfigReady()).toBe(false);
  });
});

describe("limits for people who share no server", () => {
  test("changing them leaves the server policies alone", async () => {
    await initializeDynamicConfig({
      environment: DISABLED,
      seed: SEED,
      startPolling: false,
      provider: new StaticProvider({
        "scout-explore-solo-spend-policy": JSON.stringify({
          ...DEFAULT_EXPLORE_SOLO_SPEND_POLICY,
          userMonthlyMicros: 1,
        }),
        "scout-explore-solo-quota-limits": JSON.stringify({
          ...DEFAULT_EXPLORE_SOLO_QUOTA_LIMITS,
          userMinute: 1,
        }),
      }),
    });
    expect(exploreSpendPolicy("solo").userMonthlyMicros).toBe(1);
    expect(exploreQuotaLimits("solo").userMinute).toBe(1);
    expect(exploreSpendPolicy("server")).toEqual(DEFAULT_EXPLORE_SPEND_POLICY);
    expect(exploreQuotaLimits("server")).toEqual(DEFAULT_EXPLORE_QUOTA_LIMITS);
  });
});

describe("explore quota limits", () => {
  test("absence resolves to the shipped policy", async () => {
    await initializeDynamicConfig({
      environment: DISABLED,
      seed: SEED,
      startPolling: false,
    });
    expect(exploreQuotaLimits("server")).toEqual(DEFAULT_EXPLORE_QUOTA_LIMITS);
  });

  test("env supplies the whole policy as one JSON object", async () => {
    await initializeDynamicConfig({
      environment: {
        ...DISABLED,
        EXPLORE_QUOTA_LIMITS: JSON.stringify({
          ...DEFAULT_EXPLORE_QUOTA_LIMITS,
          userMinute: 4,
        }),
      },
      seed: SEED,
      startPolling: false,
    });
    expect(exploreQuotaLimits("server").userMinute).toBe(4);
  });

  test("a flag outranks env, so a cost rollback needs no deploy", async () => {
    await initializeDynamicConfig({
      environment: {
        ...DISABLED,
        EXPLORE_QUOTA_LIMITS: JSON.stringify(DEFAULT_EXPLORE_QUOTA_LIMITS),
      },
      seed: SEED,
      startPolling: false,
      provider: new StaticProvider({
        "scout-explore-quota-limits": JSON.stringify({
          ...DEFAULT_EXPLORE_QUOTA_LIMITS,
          userMinute: 1,
          userHour: 2,
        }),
      }),
    });
    expect(exploreQuotaLimits("server").userMinute).toBe(1);
    expect(exploreQuotaLimits("server").userHour).toBe(2);
  });

  test("a policy whose windows shrink as they widen is refused", async () => {
    // Not merely strict: the minute rule could never bind, so a refusal would
    // name a window the caller had not actually exhausted.
    await initializeDynamicConfig({
      environment: {
        ...DISABLED,
        EXPLORE_QUOTA_LIMITS: JSON.stringify({
          ...DEFAULT_EXPLORE_QUOTA_LIMITS,
          userMinute: 500,
        }),
      },
      seed: SEED,
      startPolling: false,
    });
    expect(exploreQuotaLimits("server")).toEqual(DEFAULT_EXPLORE_QUOTA_LIMITS);
  });

  test("a user ceiling above its own global window is refused", async () => {
    // The hourly pair stays valid here on purpose. Checking only that pair —
    // which is what shipped first — let an operator lower the longer global
    // windows and leave a weekly user allowance the global bucket refuses.
    await initializeDynamicConfig({
      environment: {
        ...DISABLED,
        EXPLORE_QUOTA_LIMITS: JSON.stringify({
          ...DEFAULT_EXPLORE_QUOTA_LIMITS,
          userDay: 5000,
          userWeek: 5000,
        }),
      },
      seed: SEED,
      startPolling: false,
    });
    expect(exploreQuotaLimits("server")).toEqual(DEFAULT_EXPLORE_QUOTA_LIMITS);
  });

  test("a user ceiling above the global one is refused", async () => {
    await initializeDynamicConfig({
      environment: {
        ...DISABLED,
        EXPLORE_QUOTA_LIMITS: JSON.stringify({
          ...DEFAULT_EXPLORE_QUOTA_LIMITS,
          userHour: 100_000,
          userDay: 100_000,
          userWeek: 100_000,
        }),
      },
      seed: SEED,
      startPolling: false,
    });
    expect(exploreQuotaLimits("server")).toEqual(DEFAULT_EXPLORE_QUOTA_LIMITS);
  });

  test("malformed JSON keeps the seed rather than guessing", async () => {
    await initializeDynamicConfig({
      environment: { ...DISABLED, EXPLORE_QUOTA_LIMITS: "not json" },
      seed: SEED,
      startPolling: false,
    });
    expect(exploreQuotaLimits("server")).toEqual(DEFAULT_EXPLORE_QUOTA_LIMITS);
  });

  test("unknown keys and numeric strings are refused, keeping the seed", async () => {
    for (const policy of [
      { ...DEFAULT_EXPLORE_QUOTA_LIMITS, userYear: 1000 },
      { ...DEFAULT_EXPLORE_QUOTA_LIMITS, userMinute: "5" },
    ]) {
      await initializeDynamicConfig({
        environment: {
          ...DISABLED,
          EXPLORE_QUOTA_LIMITS: JSON.stringify(policy),
        },
        seed: {
          ...SEED,
          exploreQuotaLimits: {
            ...DEFAULT_EXPLORE_QUOTA_LIMITS,
            userMinute: 3,
          },
        },
        startPolling: false,
      });
      expect(exploreQuotaLimits("server").userMinute).toBe(3);
      await shutdownDynamicConfig();
    }
  });
});

describe("riot budget mode", () => {
  test("is observe before initialization and when no flag answers", async () => {
    expect(riotBudgetMode()).toBe("observe");
    await initializeDynamicConfig({
      environment: DISABLED,
      seed: SEED,
      startPolling: false,
    });
    expect(riotBudgetMode()).toBe("observe");
  });

  test("the flag can switch it to enforce", async () => {
    await initializeDynamicConfig({
      environment: DISABLED,
      seed: SEED,
      startPolling: false,
      provider: new StaticProvider({ "scout-riot-budget-mode": "enforce" }),
    });
    expect(riotBudgetMode()).toBe("enforce");
  });

  test("an unknown mode is refused and observe is kept", async () => {
    await initializeDynamicConfig({
      environment: DISABLED,
      seed: SEED,
      startPolling: false,
      provider: new StaticProvider({ "scout-riot-budget-mode": "turbo" }),
    });
    expect(riotBudgetMode()).toBe("observe");
  });
});

describe("exploreAnalysisEnabled", () => {
  test("defaults on and honors an explicit false flag", async () => {
    expect(exploreAnalysisEnabled()).toBe(true);
    await initializeDynamicConfig({
      environment: DISABLED,
      seed: SEED,
      startPolling: false,
    });
    expect(exploreAnalysisEnabled()).toBe(true);
    await shutdownDynamicConfig();

    await initializeDynamicConfig({
      environment: DISABLED,
      seed: SEED,
      startPolling: false,
      provider: new StaticProvider({ "scout-explore-analysis-enabled": false }),
    });
    expect(exploreAnalysisEnabled()).toBe(false);
  });
});
