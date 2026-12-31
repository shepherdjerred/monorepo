import { resetConfigurationForTests } from "#src/configuration.ts";
import {
  addFlagOverride,
  getFlag,
  isPolicyEnabled,
  listGuildsWithFlagDeclared,
  listGuildsWithFlagEnabled,
  ME,
  MY_SERVER,
  resetFlagOverrides,
} from "#src/configuration/flags.ts";
import {
  DiscordAccountIdSchema,
  DiscordGuildIdSchema,
} from "@scout-for-lol/data/index.ts";
import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import { StaticProvider } from "@shepherdjerred/feature-flags/providers/static.ts";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

const OTHER_GUILD = DiscordGuildIdSchema.parse("2337623164146155593");
const SOMEONE = DiscordAccountIdSchema.parse("160509172704739399");
const originalEnvironment = Bun.env["ENVIRONMENT"];
const PRODUCTION_DENIED_FLAGS = [
  "dares_enabled",
  "dare_notifications_enabled",
  "duels_enabled",
  "voice_assistant_enabled",
  "scout_coach_proactive",
] as const;

/** Off in production by Flags's managed state, not by a code-level denial. */
const SCOUT_CLIENT_FLAGS = [
  "scout_client_ingestion",
  "scout_client_result_recovery",
] as const;

/**
 * Surfaces the policy deliberately does NOT deny: they are beta today by
 * ordinary flag state, so production access is a Flags decision. Without this
 * list the denial test passes just as well when the policy denies everything.
 */
const PRODUCTION_ALLOWED_FLAGS = [
  "ai_reports_unlimited",
  "challenge_runs_enabled",
  "clash_surface",
  "explore_on_demand_riot_enabled",
  "hall_of_fame_enabled",
] as const;

/** Flags enabled by default in both beta and production. */
const DEFAULT_ON_FLAGS = [
  "riot_account_linking_enabled",
  "ai_reports_enabled",
  "explore_creation_enabled",
  "scout_operations_console_enabled",
  "initial_match_history_import_enabled",
] as const;

beforeEach(() => {
  Bun.env["ENVIRONMENT"] = "beta";
  resetConfigurationForTests();
});

afterEach(() => {
  // The registry is process-wide. Restoring rather than clearing keeps this
  // file from switching `debug` off for every test that runs after it.
  resetFlagOverrides("debug");
  resetFlagOverrides("initial_match_history_import_enabled");
  for (const flag of [...PRODUCTION_DENIED_FLAGS, ...SCOUT_CLIENT_FLAGS]) {
    resetFlagOverrides(flag);
  }
  if (originalEnvironment === undefined) {
    delete Bun.env["ENVIRONMENT"];
  } else {
    Bun.env["ENVIRONMENT"] = originalEnvironment;
  }
  resetConfigurationForTests();
});

describe("production hard-disable policy", () => {
  test("wins over local overrides and guild enumeration", () => {
    Bun.env["ENVIRONMENT"] = "prod";
    resetConfigurationForTests();

    for (const flag of PRODUCTION_DENIED_FLAGS) {
      expect(getFlag(flag, { server: MY_SERVER, user: SOMEONE })).toBe(false);
      expect(listGuildsWithFlagEnabled(flag)).toEqual([]);
      expect(listGuildsWithFlagDeclared(flag)).toEqual([]);
    }
  });

  test("wins over affirmative provider answers", async () => {
    Bun.env["ENVIRONMENT"] = "prod";
    resetConfigurationForTests();
    await initFeatureFlags({
      environment: { FEATURE_FLAGS_MODE: "disabled" },
      provider: new StaticProvider({
        dares_enabled: true,
        dare_notifications_enabled: true,
        duels_enabled: true,
        voice_assistant_enabled: true,
        scout_coach_proactive: true,
      }),
    });

    for (const flag of PRODUCTION_DENIED_FLAGS) {
      await expect(
        isPolicyEnabled(flag, { server: MY_SERVER, user: SOMEONE }),
      ).resolves.toBe(false);
    }
    await shutdownFeatureFlags();
  });

  test.each(["beta", "prod"])(
    "keeps access without a server off in %s until it is turned on",
    (environment) => {
      Bun.env["ENVIRONMENT"] = environment;
      resetConfigurationForTests();
      for (const user of [ME, SOMEONE]) {
        expect(getFlag("scout_solo_access_enabled", { user })).toBe(false);
        expect(
          getFlag("scout_solo_access_enabled", { user, server: MY_SERVER }),
        ).toBe(false);
      }
    },
  );

  test("drops beta rollouts from the production fallback", () => {
    Bun.env["ENVIRONMENT"] = "prod";
    resetConfigurationForTests();

    for (const flag of PRODUCTION_ALLOWED_FLAGS) {
      expect(getFlag(flag, { server: MY_SERVER, user: ME })).toBe(false);
      expect(listGuildsWithFlagEnabled(flag)).toEqual([]);
    }
  });

  test("allows Scout Client provider answers in beta", async () => {
    await initFeatureFlags({
      environment: { FEATURE_FLAGS_MODE: "disabled" },
      provider: new StaticProvider({
        scout_client_ingestion: true,
        scout_client_result_recovery: true,
      }),
    });
    try {
      for (const flag of SCOUT_CLIENT_FLAGS) {
        await expect(isPolicyEnabled(flag, { user: SOMEONE })).resolves.toBe(
          true,
        );
      }
    } finally {
      await shutdownFeatureFlags();
    }
  });

  test("fails native-client ingress closed without the production provider", () => {
    Bun.env["ENVIRONMENT"] = "prod";
    resetConfigurationForTests();

    for (const flag of SCOUT_CLIENT_FLAGS) {
      expect(getFlag(flag, { user: ME, server: MY_SERVER })).toBe(false);
      expect(getFlag(flag, { user: SOMEONE })).toBe(false);
    }
  });

  test.each([true, false])(
    "leaves the Scout Client to Flags in production when it answers %s",
    async (answer) => {
      Bun.env["ENVIRONMENT"] = "prod";
      resetConfigurationForTests();
      await initFeatureFlags({
        environment: { FEATURE_FLAGS_MODE: "disabled" },
        provider: new StaticProvider({
          scout_client_ingestion: answer,
          scout_client_result_recovery: answer,
        }),
      });
      try {
        for (const flag of SCOUT_CLIENT_FLAGS) {
          await expect(
            isPolicyEnabled(flag, { server: MY_SERVER, user: SOMEONE }),
          ).resolves.toBe(answer);
        }
      } finally {
        await shutdownFeatureFlags();
      }
    },
  );

  test("keeps those same beta rollouts outside production", () => {
    Bun.env["ENVIRONMENT"] = "beta";
    resetConfigurationForTests();

    expect(getFlag("hall_of_fame_enabled", { server: MY_SERVER })).toBe(true);
    expect(getFlag("challenge_runs_enabled", { server: MY_SERVER })).toBe(true);
    expect(getFlag("clash_surface", { server: MY_SERVER })).toBe(true);
    expect(getFlag("ai_reports_unlimited", { user: ME })).toBe(true);
    expect(listGuildsWithFlagEnabled("hall_of_fame_enabled")).toEqual([
      MY_SERVER,
    ]);
    // Beta's managed default is on for everyone; the fallback matches it.
    for (const flag of SCOUT_CLIENT_FLAGS) {
      expect(getFlag(flag, { user: ME })).toBe(true);
      expect(getFlag(flag, { user: SOMEONE })).toBe(true);
    }
  });

  test("leaves every other surface to its ordinary flag", async () => {
    Bun.env["ENVIRONMENT"] = "prod";
    resetConfigurationForTests();
    await initFeatureFlags({
      environment: { FEATURE_FLAGS_MODE: "disabled" },
      provider: new StaticProvider({
        ai_reports_unlimited: true,
        challenge_runs_enabled: true,
        clash_surface: true,
        explore_on_demand_riot_enabled: true,
        hall_of_fame_enabled: true,
      }),
    });

    for (const flag of PRODUCTION_ALLOWED_FLAGS) {
      await expect(
        isPolicyEnabled(flag, { server: MY_SERVER, user: SOMEONE }),
      ).resolves.toBe(true);
    }
    await shutdownFeatureFlags();
  });
});

describe("Dare flag", () => {
  test("is off by default and enabled only for the beta guild", () => {
    expect(getFlag("dares_enabled", { server: OTHER_GUILD })).toBe(false);
    expect(getFlag("dares_enabled", { server: MY_SERVER })).toBe(true);
  });
});

describe("Default-on production flags", () => {
  test.each(["beta", "prod"])(
    "default on for every user in %s and honor a provider disable",
    async (environment) => {
      Bun.env["ENVIRONMENT"] = environment;
      resetConfigurationForTests();
      const attributes = {
        stage: environment,
        user: SOMEONE,
        server: OTHER_GUILD,
      };
      for (const flag of DEFAULT_ON_FLAGS) {
        expect(getFlag(flag, attributes)).toBe(true);
      }
      await initFeatureFlags({
        environment: { FEATURE_FLAGS_MODE: "disabled" },
        provider: new StaticProvider(
          Object.fromEntries(DEFAULT_ON_FLAGS.map((flag) => [flag, false])),
        ),
      });
      try {
        for (const flag of DEFAULT_ON_FLAGS) {
          await expect(isPolicyEnabled(flag, attributes)).resolves.toBe(false);
        }
      } finally {
        await shutdownFeatureFlags();
      }
    },
  );
});

describe("initial history import flag", () => {
  test("is default-on and can disable one guild in production", () => {
    Bun.env["ENVIRONMENT"] = "prod";
    resetConfigurationForTests();
    expect(
      getFlag("initial_match_history_import_enabled", {
        server: OTHER_GUILD,
      }),
    ).toBe(true);

    addFlagOverride("initial_match_history_import_enabled", false, {
      server: OTHER_GUILD,
    });
    expect(
      getFlag("initial_match_history_import_enabled", {
        server: OTHER_GUILD,
      }),
    ).toBe(false);
    resetFlagOverrides("initial_match_history_import_enabled");
  });
});

describe("listGuildsWithFlagEnabled", () => {
  test("returns the guild a flag is switched on for", () => {
    // Reset first: another test file may have cleared this flag, and the
    // registry is shared across the whole process.
    resetFlagOverrides("dares_enabled");
    expect(listGuildsWithFlagEnabled("dares_enabled")).toEqual([MY_SERVER]);
  });

  test("follows the registry when a second guild is enabled", () => {
    // The point of deriving this from the registry rather than hard-coding it:
    // enabling a flag somewhere new registers the command there with no second
    // edit.
    addFlagOverride("debug", true, { server: OTHER_GUILD });
    expect(listGuildsWithFlagEnabled("debug")).toContain(OTHER_GUILD);
  });

  test("ignores an override that only enables a flag for one person", () => {
    // `{ server, user }` means one member has it, not that the guild does —
    // registering a command for everyone there on that basis would be wrong.
    addFlagOverride("debug", true, { server: OTHER_GUILD, user: SOMEONE });

    expect(listGuildsWithFlagEnabled("debug")).not.toContain(OTHER_GUILD);
    expect(getFlag("debug", { server: OTHER_GUILD, user: SOMEONE })).toBe(true);
    expect(getFlag("debug", { server: OTHER_GUILD })).toBe(false);
  });

  test("ignores an override that switches a flag off", () => {
    addFlagOverride("debug", false, { server: OTHER_GUILD });
    expect(listGuildsWithFlagEnabled("debug")).not.toContain(OTHER_GUILD);
  });

  test("does not repeat a guild listed twice", () => {
    addFlagOverride("debug", true, { server: OTHER_GUILD });
    addFlagOverride("debug", true, { server: OTHER_GUILD });
    const guilds = listGuildsWithFlagEnabled("debug");
    expect(guilds.filter((guild) => guild === OTHER_GUILD)).toHaveLength(1);
  });

  test("every returned guild actually reads as enabled", () => {
    resetFlagOverrides("dares_enabled");
    for (const guild of listGuildsWithFlagEnabled("dares_enabled")) {
      expect(getFlag("dares_enabled", { server: guild })).toBe(true);
    }
  });

  // Not tested: the throw for a flag that defaults to true. Every flag in the
  // registry defaults to false and there is no public way to change a default,
  // so any test here would be asserting against a flag that cannot exist. The
  // guard stays because returning [] for such a flag would quietly unregister
  // its command everywhere, which is far worse than a loud failure.
});

describe("listGuildsWithFlagDeclared", () => {
  test("returns the guild a flag is switched on for", () => {
    resetFlagOverrides("dares_enabled");
    expect(listGuildsWithFlagDeclared("dares_enabled")).toEqual([MY_SERVER]);
  });

  // The whole reason this exists next to `listGuildsWithFlagEnabled`. Guild
  // command registration is a PUT that REPLACES a guild's command list, so a
  // guild whose flag was switched off has to stay in the reconciliation set —
  // visiting only the enabled guilds leaves Discord serving the command there
  // forever.
  test("keeps a guild whose override switches the flag off", () => {
    addFlagOverride("debug", false, { server: OTHER_GUILD });

    expect(listGuildsWithFlagEnabled("debug")).not.toContain(OTHER_GUILD);
    expect(listGuildsWithFlagDeclared("debug")).toContain(OTHER_GUILD);
  });

  test("is a superset of the enabled list", () => {
    addFlagOverride("debug", true, { server: MY_SERVER });
    addFlagOverride("debug", false, { server: OTHER_GUILD });

    const declared = listGuildsWithFlagDeclared("debug");
    for (const guild of listGuildsWithFlagEnabled("debug")) {
      expect(declared).toContain(guild);
    }
  });

  test("ignores an override scoped to one person in a guild", () => {
    // Same rule as the enabled list: `{ server, user }` says something about a
    // member, not about the guild, so it must not pull the guild into a
    // reconciliation that would clear that guild's commands.
    addFlagOverride("debug", false, { server: OTHER_GUILD, user: SOMEONE });
    expect(listGuildsWithFlagDeclared("debug")).not.toContain(OTHER_GUILD);
  });

  test("does not repeat a guild declared twice", () => {
    addFlagOverride("debug", true, { server: OTHER_GUILD });
    addFlagOverride("debug", false, { server: OTHER_GUILD });
    const guilds = listGuildsWithFlagDeclared("debug");
    expect(guilds.filter((guild) => guild === OTHER_GUILD)).toHaveLength(1);
  });
});

describe("isPolicyEnabled", () => {
  afterEach(async () => {
    await shutdownFeatureFlags();
  });

  test("a resolved false stops the local guild fallback", async () => {
    await initFeatureFlags({
      environment: { FEATURE_FLAGS_MODE: "disabled" },
      provider: new StaticProvider({ dares_enabled: false }),
    });

    // The static provider's resolved false must stop the local beta fallback;
    // this catches the dangerous false-is-absence regression.
    await expect(
      isPolicyEnabled("dares_enabled", { server: MY_SERVER }),
    ).resolves.toBe(false);
  });

  test("keeps targeted fail-closed defaults when the provider is unavailable", async () => {
    await initFeatureFlags({
      environment: { FEATURE_FLAGS_MODE: "disabled" },
    });

    await expect(
      isPolicyEnabled("hall_of_fame_enabled", { server: OTHER_GUILD }),
    ).resolves.toBe(false);
    await expect(
      isPolicyEnabled("hall_of_fame_enabled", { server: MY_SERVER }),
    ).resolves.toBe(true);
  });
});
